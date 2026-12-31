import {
  LlmProviderSettings,
  ProviderProxySettings,
} from "./llm-provider-settings";
import {
  AgentEnvironmentSettings,
  AgentIdleSettings,
  AgentProxySettings,
  AgentSettings,
} from "../../builtin-plugins/agents/agent-settings";
import {
  ADD_BUTTON_CLASS,
  EmptySettingsList,
  Field,
  INPUT_CLASS,
  REMOVE_BUTTON,
  SectionHeader,
  SETTINGS_CARD,
  StatusBadge,
} from "./settings-fields";
import {
  NOT_SET_IN_MAIN_SETTINGS,
  ProxySettingsSection,
  TranslationSettingsSection,
} from "./runtime-settings-sections";
import { PluginMount } from "../plugin-host/mount";
import {
  AiButton,
  useAssistantNavigationGuard,
  pluginPreset,
} from "../ai/ai-button";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  usePluginClients,
  useSettingsPages,
} from "../plugin-host/react";
import { resolvePluginIcon } from "../plugins/plugin-icon";
import ProcessRefreshSettings from "./process-refresh-settings";
import AppearanceSettings, {
  type AppearanceThemeControl,
} from "./appearance-settings";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import type {
  CodexDeckConfigFileResponse,
  CodexDeckConfigWriteResponse,
  CodexDeckUpdateMethod,
  CodexDeckUpdateOutputResponse,
  CodexDeckUpdateResponse,
  CodexDeckUpdateStatusResponse,
} from "@codex-deck/api";
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  EyeOff,
  FolderCog,
  GitBranch,
  Languages,
  Loader2,
  Network,
  Package,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ServerCog,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  checkCodexDeckNpmUpdate,
  getCodexDeckUpdateOutput,
  getCodexDeckUpdateStatus,
  subscribeCodexDeckUpdateOutput,
  updateCodexDeckDaemon,
} from "../api";
import {
  type EditableCodexDeckConfig,
  type EditableRemoteConfig,
} from "../codex-deck-config";
import { useCodexDeckConfigEditor } from "../hooks/use-codex-deck-config-editor";
import { useCodexHomeConfigEditor } from "../hooks/use-codex-home-config-editor";
import { isHomeSettingSet, type HomeSetting } from "../home-settings";
import { usePageVisibility } from "../hooks/use-page-visibility";
import {
  UnsavedChangesScope,
  useUnsavedChangesGuard,
} from "../hooks/use-unsaved-changes";
import {
  CONVERSATION_HOVER_FIELDS,
  DEFAULT_CONVERSATION_HOVER_SETTINGS,
} from "../../api/conversation-hover-settings";

interface ConfigModalProps {
  open: boolean;
  /** A plugin settings page (its id) to show when the modal opens. */
  pluginPageOnOpen?: string | null;
  addHomeOnOpen?: boolean;
  addProviderOnOpen?: boolean;
  /** Open on the agents (Codex homes section). */
  agentsOnOpen?: boolean;
  /** Also start a new custom agent's card. */
  addAgentOnOpen?: boolean;
  /** The Agents built-in runs, so its settings are shown. */
  agentsEnabled?: boolean;
  /** Agents or their homes changed: refresh the home picker. */
  onAgentsSaved?: () => void;
  providers?: import("@codex-deck/api").CodexHomeDescriptor[];
  onProviderSaved: (
    provider: import("@codex-deck/api").CodexHomeDescriptor,
  ) => void;
  onProviderRemoved: (id: string) => void;
  onClose: () => void;
  /**
   * The selected home or provider. An additional Codex home's own settings,
   * a chat provider's proxy and an agent home's idle stop and environment
   * get a tab of their own; the main home's settings are all Main settings.
   */
  currentCodexHome?: import("@codex-deck/api").CodexHomeDescriptor | null;
  onApplied: (
    response: Pick<CodexDeckConfigWriteResponse, "homes" | "mainHomeId">,
  ) => void;
  /** The page's theme, shown and changed in the Appearance section. */
  theme?: AppearanceThemeControl;
}

/** Main settings, or the selected home's (or provider's) own settings. */
type SettingsScope = "main" | "home";

type ConfigSection =
  | "general"
  | "appearance"
  | "hover"
  | "translation"
  | "proxy"
  | "homes"
  | "remote"
  | "updates"
  | "advanced"
  | "home-translation"
  | "home-proxy"
  | "provider-proxy"
  | "agent-general"
  | "agent-proxy"
  | "agent-env"
  | `plugin:${string}`;

interface ConfigValidation {
  port: string | null;
  homes: Record<number, string[]>;
  count: number;
}

const SECTIONS: Array<{
  id: ConfigSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: "general", label: "General", icon: ServerCog },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "hover", label: "Floating tip", icon: Eye },
  { id: "translation", label: "Translation", icon: Languages },
  { id: "proxy", label: "Proxy", icon: Network },
  { id: "homes", label: "Codex homes", icon: FolderCog },
  { id: "remote", label: "Remote", icon: Network },
  { id: "updates", label: "Updates", icon: Download },
  { id: "advanced", label: "Advanced", icon: Code2 },
];

/** The selected home's translation_* keys and [proxy]. */
const HOME_OVERRIDE_SECTIONS: typeof SECTIONS = [
  { id: "home-translation", label: "Translation", icon: Languages },
  { id: "home-proxy", label: "Proxy", icon: Network },
];

const MAIN_HOME_SOURCE_LABELS: Record<
  NonNullable<CodexDeckConfigFileResponse["mainCodexHome"]>["source"],
  string
> = {
  cli: "Set by --dir",
  env: "Set by CODEX_HOME",
  default: "Default location",
};

function OptionalBooleanControl({
  value,
  disabled,
  onChange,
  label,
}: {
  value: boolean | null;
  disabled: boolean;
  onChange: (value: boolean | null) => void;
  label: string;
}) {
  const options: Array<{ value: boolean | null; label: string }> = [
    { value: null, label: "Default" },
    { value: true, label: "On" },
    { value: false, label: "Off" },
  ];
  return (
    <div
      className="grid h-9 grid-cols-3 rounded border border-zinc-700 bg-zinc-950 p-0.5"
      role="group"
      aria-label={label}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.label}
            type="button"
            onClick={() => onChange(option.value)}
            disabled={disabled}
            aria-pressed={selected}
            className={`rounded-sm px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              selected
                ? "bg-zinc-700 text-zinc-100 shadow-sm"
                : "text-zinc-500 hover:bg-zinc-800/70 hover:text-zinc-300"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function SecretInput({
  value,
  disabled,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  placeholder?: string;
  label: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        className={`${INPUT_CLASS} pr-10 font-mono text-xs`}
      />
      <button
        type="button"
        onClick={() => setVisible((current) => !current)}
        disabled={disabled}
        className="absolute right-1 top-1 h-7 w-7 rounded-sm text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 disabled:cursor-not-allowed disabled:opacity-50"
        title={`${visible ? "Hide" : "Show"} ${label}`}
        aria-label={`${visible ? "Hide" : "Show"} ${label}`}
      >
        {visible ? (
          <EyeOff className="mx-auto h-3.5 w-3.5" />
        ) : (
          <Eye className="mx-auto h-3.5 w-3.5" />
        )}
      </button>
    </div>
  );
}

function validateConfig(config: EditableCodexDeckConfig): ConfigValidation {
  let port: string | null = null;
  const normalizedPort = config.port.trim();
  if (normalizedPort) {
    const parsedPort = Number(normalizedPort);
    if (!/^\d+$/.test(normalizedPort) || parsedPort < 1 || parsedPort > 65535) {
      port = "Port must be an integer from 1 to 65535.";
    }
  }

  const homes: Record<number, string[]> = {};
  const ids = new Map<string, number[]>();
  config.codexHomes.forEach((home, index) => {
    const errors: string[] = [];
    const id = home.id.trim();
    if (!id) {
      errors.push("Home ID is required.");
    } else if (id === "main") {
      errors.push('The ID "main" is reserved.');
    } else if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      errors.push("Use only letters, numbers, underscores, and hyphens.");
    }
    if (!home.path.trim()) {
      errors.push("Directory path is required.");
    }
    if (id) {
      const indexes = ids.get(id) ?? [];
      indexes.push(index);
      ids.set(id, indexes);
    }
    if (errors.length > 0) {
      homes[index] = errors;
    }
  });
  for (const indexes of ids.values()) {
    if (indexes.length < 2) {
      continue;
    }
    for (const index of indexes) {
      homes[index] = [...(homes[index] ?? []), "Home IDs must be unique."];
    }
  }

  return {
    port,
    homes,
    count: (port ? 1 : 0) + Object.keys(homes).length,
  };
}

export default function ConfigModal(props: ConfigModalProps) {
  const {
    open,
    addHomeOnOpen = false,
    addProviderOnOpen = false,
    agentsOnOpen = false,
    addAgentOnOpen = false,
    onClose,
    onApplied,
    pluginPageOnOpen = null,
    currentCodexHome = null,
  } = props;
  const pages = useSettingsPages();
  const clients = usePluginClients();
  const deckContext = useDeckContext();
  const [addingProvider, setAddingProvider] = useState(false);
  const editor = useCodexDeckConfigEditor({ open, addHomeOnOpen, onApplied });
  // An additional home overrides translation and proxy in its own file and
  // installs its own package plugins. The main home's file and plugins are
  // Main settings, so it has no Current home settings tab.
  const homeHasOverrides = Boolean(
    currentCodexHome && !currentCodexHome.kind && !currentCodexHome.isMain,
  );
  // A chat provider's proxy and an agent home's idle stop and environment
  // are its own settings, each saved with its own button.
  const providerHome =
    currentCodexHome?.kind === "llm" ? currentCodexHome : null;
  const agentHome =
    currentCodexHome?.kind === "agent" && currentCodexHome.agentId
      ? currentCodexHome
      : null;
  const originHome = providerHome ?? agentHome;
  const agentPages = agentHome
    ? filterEntriesForHomeKind(
        pages.filter((page) => page.scope === "agent"),
        clients,
        "agent",
      )
    : [];
  const pluginPages = [...pages.filter((page) => !page.scope), ...agentPages];
  const homeEditor = useCodexHomeConfigEditor({
    open,
    homeId: homeHasOverrides ? (currentCodexHome?.id ?? null) : null,
    onApplied,
  });
  const homeDisabled = homeEditor.loading || homeEditor.saving;
  const homeMainSettings = homeEditor.file?.mainSettings;
  const toPluginSection = (page: (typeof pluginPages)[number]) => ({
    id: `plugin:${page.id}` as ConfigSection,
    label: page.title,
    icon: page.icon ? resolvePluginIcon(page.icon) : Package,
  });
  // Package plugins are installed in each Codex home, so an additional
  // home's plugin pages are in its tab. Built-in pages stay in Main settings.
  const mainSections = [
    ...SECTIONS,
    ...pluginPages
      .filter(
        (page) =>
          !page.scope && (!homeHasOverrides || page.source !== "package"),
      )
      .map(toPluginSection),
  ];
  const homeSections: typeof SECTIONS = providerHome
    ? [{ id: "provider-proxy", label: "Proxy", icon: Network }]
    : agentHome
      ? [
          { id: "agent-general", label: "General", icon: ServerCog },
          { id: "agent-proxy", label: "Proxy", icon: Network },
          { id: "agent-env", label: "Environment", icon: SlidersHorizontal },
          ...agentPages.map(toPluginSection),
        ]
      : homeHasOverrides
        ? [
            ...HOME_OVERRIDE_SECTIONS,
            ...pluginPages
              .filter((page) => page.source === "package")
              .map(toPluginSection),
          ]
        : [];
  const [settingsScope, setSettingsScope] = useState<SettingsScope>("main");
  const scope: SettingsScope = homeSections.length > 0 ? settingsScope : "main";
  const [mainSection, setMainSection] = useState<ConfigSection>("general");
  const [homeSection, setHomeSection] =
    useState<ConfigSection>("home-translation");
  const currentSectionRef = useRef<HTMLButtonElement>(null);
  const activeSection: ConfigSection =
    scope === "main"
      ? mainSection
      : homeSections.some((section) => section.id === homeSection)
        ? homeSection
        : homeSections[0]!.id;
  const setActiveSection = (section: ConfigSection) =>
    scope === "main" ? setMainSection(section) : setHomeSection(section);
  useEffect(() => {
    if (open)
      currentSectionRef.current?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
  }, [open, activeSection]);
  const usesHomeEditor = scope === "home" && !originHome;
  const usesOwnSave = scope === "home" && !!originHome;
  const homeOverrideSection =
    activeSection === "home-translation" || activeSection === "home-proxy";
  const homeLabel = currentCodexHome?.label ?? "This home";
  const homeSettings = homeHasOverrides ? homeEditor.settings : null;
  // A Main settings section the selected home sets itself, and a Current
  // home settings section it leaves to Main settings, show a warning.
  const mainScopeWarning = (setting: HomeSetting) =>
    homeSettings && isHomeSettingSet(setting, homeSettings)
      ? "overridden"
      : null;
  const homeScopeWarning = (setting: HomeSetting) =>
    homeSettings && !isHomeSettingSet(setting, homeSettings) ? "not-set" : null;
  const pluginPagesRef = useRef(pluginPages);
  pluginPagesRef.current = pluginPages;
  const homeHasOverridesRef = useRef(homeHasOverrides);
  homeHasOverridesRef.current = homeHasOverrides;
  const {
    content,
    config,
    loading,
    saving,
    error,
    result,
    homeToFocus,
    isDirty,
  } = editor;
  const path = editor.file?.path ?? "";
  const configWarnings = editor.file?.warnings ?? [];
  const mainCodexHome = editor.file?.mainCodexHome;
  const effectiveHoverSettings =
    editor.file?.hoverSettings ?? DEFAULT_CONVERSATION_HOVER_SETTINGS;
  const updateStructuredConfig = editor.setConfig;
  const newHomeIdInputRef = useRef<HTMLInputElement>(null);
  const [updateStatus, setUpdateStatus] =
    useState<CodexDeckUpdateStatusResponse | null>(null);
  const [updateMethod, setUpdateMethod] =
    useState<CodexDeckUpdateMethod>("source");
  const [sourceRoot, setSourceRoot] = useState("");
  const [loadingUpdateStatus, setLoadingUpdateStatus] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  const [updateOutput, setUpdateOutput] =
    useState<CodexDeckUpdateOutputResponse | null>(null);
  const [updateRestartOutput, setUpdateRestartOutput] = useState("");
  const updateOutputRef = useRef<HTMLTextAreaElement>(null);
  const followUpdateOutputRef = useRef(true);
  const ignoredUpdateIdRef = useRef<string | null>(null);
  const receivedUpdateIdRef = useRef<string | null>(null);
  const isPageVisible = usePageVisibility();

  const validation = useMemo(() => validateConfig(config), [config]);
  const disabled = loading || saving || applyingUpdate;
  const hasBlockingValidation =
    activeSection !== "advanced" && validation.count > 0;
  // The config draft is shared by every built-in section and kept while the
  // modal is hidden, so only closing or reloading can drop it. Section-local
  // editors (provider forms, plugin views) report through `unsaved.scope` and
  // are dropped by switching sections too.
  const unsaved = useUnsavedChangesGuard(isDirty || homeEditor.isDirty);
  const closeBusy = saving || homeEditor.saving || applyingUpdate;
  const discardDrafts = () => {
    editor.discard();
    homeEditor.discard();
    setAddingProvider(false);
  };
  const requestClose = () =>
    unsaved.requestLeave(onClose, { busy: closeBusy, discard: discardDrafts });
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  useAssistantNavigationGuard(open, (proceed) =>
    unsaved.requestLeave(
      () => {
        onClose();
        proceed();
      },
      { busy: closeBusy, discard: discardDrafts },
    ),
  );
  const requestReload = () =>
    usesHomeEditor
      ? unsaved.requestLeave(homeEditor.reload, {
          hasUnsavedChanges: homeEditor.isDirty,
          message:
            "Reloading replaces your unsaved changes with the saved settings.",
        })
      : unsaved.requestLeave(editor.reload, {
          hasUnsavedChanges: isDirty || unsaved.hasNestedUnsavedChanges,
          discard: () => setAddingProvider(false),
          message:
            "Reloading replaces your unsaved changes with the saved settings.",
        });

  // Both drafts survive a tab switch; section-local editors do not.
  const requestScope = (next: SettingsScope) => {
    if (next === scope) return;
    unsaved.requestLeave(() => setSettingsScope(next), {
      hasUnsavedChanges: unsaved.hasNestedUnsavedChanges,
      discard: () => setAddingProvider(false),
      message:
        "Leaving this section discards the changes you have not saved here.",
    });
  };
  const requestSection = (section: ConfigSection) => {
    if (section === activeSection) return;
    unsaved.requestLeave(() => setActiveSection(section), {
      hasUnsavedChanges: unsaved.hasNestedUnsavedChanges,
      discard: () => setAddingProvider(false),
      message:
        "Leaving this section discards the changes you have not saved here.",
    });
  };
  const cancelUnsavedPrompt = unsaved.cancel;
  useEffect(() => {
    if (!open) cancelUnsavedPrompt();
  }, [cancelUnsavedPrompt, open]);

  const updateBusy = Boolean(
    loadingUpdateStatus ||
    checkingUpdate ||
    disabled ||
    updateStatus?.updateInProgress ||
    updateOutput?.updateInProgress,
  );

  useEffect(() => {
    if (
      !open ||
      disabled ||
      activeSection !== "homes" ||
      homeToFocus === null
    ) {
      return;
    }
    const input = newHomeIdInputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest" });
      editor.clearHomeFocus();
    }
  }, [activeSection, disabled, homeToFocus, open]);

  const receiveUpdateOutput = (response: CodexDeckUpdateOutputResponse) => {
    // A freshly restarted daemon has no build output. Keep the completed log.
    if (!response.updateId) {
      setUpdateOutput((output) =>
        output?.updateInProgress
          ? { ...output, updateInProgress: false }
          : output,
      );
      setUpdateStatus((status) =>
        status?.updateInProgress
          ? { ...status, updateInProgress: false }
          : status,
      );
      return;
    }
    if (response.updateId === ignoredUpdateIdRef.current) {
      return;
    }
    if (response.updateId !== receivedUpdateIdRef.current) {
      receivedUpdateIdRef.current = response.updateId;
      setUpdateRestartOutput("");
      followUpdateOutputRef.current = true;
    }
    setUpdateOutput(response);
    setUpdateStatus((status) =>
      status
        ? { ...status, updateInProgress: response.updateInProgress }
        : status,
    );
  };

  useEffect(() => {
    if (!open || activeSection !== "updates" || !isPageVisible) {
      return;
    }
    return subscribeCodexDeckUpdateOutput({ onOutput: receiveUpdateOutput });
  }, [activeSection, isPageVisible, open]);

  useEffect(() => {
    const textarea = updateOutputRef.current;
    if (textarea && followUpdateOutputRef.current) {
      textarea.scrollTop = textarea.scrollHeight;
    }
  }, [activeSection, updateOutput, updateRestartOutput]);

  useEffect(() => {
    if (applyingUpdate) {
      updateOutputRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [applyingUpdate]);

  useEffect(() => {
    if (!open) return;
    const pageOnOpen = pluginPagesRef.current.find(
      (page) => page.id === pluginPageOnOpen,
    );
    if (
      pageOnOpen?.scope === "agent" ||
      (pageOnOpen?.source === "package" && homeHasOverridesRef.current)
    ) {
      setSettingsScope("home");
      setHomeSection(`plugin:${pageOnOpen.id}`);
    } else {
      setSettingsScope("main");
      setMainSection(
        addHomeOnOpen || addProviderOnOpen || agentsOnOpen
          ? "homes"
          : pluginPageOnOpen
            ? `plugin:${pluginPageOnOpen}`
            : "general",
      );
    }
    setAddingProvider(addProviderOnOpen);
    setUpdateStatus(null);
    setUpdateError(null);
    setUpdateResult(null);
  }, [addHomeOnOpen, addProviderOnOpen, agentsOnOpen, open, pluginPageOnOpen]);
  // A settings page whose plugin unloads falls back to the general section.
  const activePluginPage = activeSection.startsWith("plugin:")
    ? pluginPages.find((page) => `plugin:${page.id}` === activeSection)
    : undefined;
  const missingPluginPage =
    activeSection.startsWith("plugin:") && !activePluginPage;
  useEffect(() => {
    if (missingPluginPage && deckContext) setActiveSection("general");
  }, [deckContext, missingPluginPage]);

  useEffect(() => {
    if (!open || activeSection !== "updates" || updateStatus) {
      return;
    }
    let cancelled = false;
    setLoadingUpdateStatus(true);
    setUpdateError(null);
    void getCodexDeckUpdateStatus()
      .then((response) => {
        if (cancelled) {
          return;
        }
        setUpdateStatus(response);
        setUpdateMethod(response.updateMethod);
        setSourceRoot(response.sourceRoot || response.defaultSourceRoot);
      })
      .catch((loadError) => {
        if (!cancelled) {
          setUpdateError(
            loadError instanceof Error ? loadError.message : String(loadError),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingUpdateStatus(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSection, open, updateStatus]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || saving || applyingUpdate) {
        return;
      }
      event.preventDefault();
      requestCloseRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [applyingUpdate, open, saving]);

  const updateRemote = (
    property: keyof EditableRemoteConfig,
    value: string,
  ) => {
    updateStructuredConfig({
      ...config,
      remote: { ...config.remote, [property]: value },
    });
  };

  const activeError = usesHomeEditor ? homeEditor.error : error;
  const activeResult = usesHomeEditor ? homeEditor.result : result;
  const activeSaving = usesHomeEditor ? homeEditor.saving : saving;

  const handleApply = () => {
    if (!hasBlockingValidation) void editor.apply();
  };

  const handleCheckNpmUpdate = async () => {
    if (checkingUpdate || applyingUpdate) {
      return;
    }
    setCheckingUpdate(true);
    setUpdateError(null);
    setUpdateResult(null);
    try {
      setUpdateStatus(await checkCodexDeckNpmUpdate());
    } catch (checkError) {
      setUpdateError(
        checkError instanceof Error ? checkError.message : String(checkError),
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const waitForDaemonRestart = async (
    response: CodexDeckUpdateResponse,
  ): Promise<void> => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      try {
        const nextStatus = await getCodexDeckUpdateStatus();
        setUpdateStatus(nextStatus);
        if (nextStatus.daemonStartedAt !== response.daemonStartedAt) {
          setUpdateMethod(nextStatus.updateMethod);
          setSourceRoot(nextStatus.sourceRoot || nextStatus.defaultSourceRoot);
          if (
            response.windowsReleaseId &&
            nextStatus.windowsTray?.releaseId !== response.windowsReleaseId
          ) {
            const error =
              "The new build could not start. The Windows tray app restored a working version of Codex Deck.";
            setUpdateResult(null);
            setUpdateError(error);
            setUpdateRestartOutput(error + "\n");
            return;
          }
          setUpdateResult(
            `${response.message} Codex Deck is back online. Reload the page to use its updated web assets.`,
          );
          setUpdateRestartOutput("Codex Deck is back online.\n");
          return;
        }
      } catch {
        // A connection failure is expected while the service manager restarts.
      }
    }
    setUpdateResult(
      `${response.message} Restart was scheduled, but the Web UI could not confirm that Codex Deck came back online.`,
    );
    setUpdateRestartOutput(
      "Restart was scheduled, but the Web UI could not confirm that the daemon came back online within 60 seconds.\n",
    );
  };

  const handleDaemonUpdate = async () => {
    if (
      updateBusy ||
      !updateStatus?.restartSupported ||
      (updateMethod === "source" && !sourceRoot.trim())
    ) {
      return;
    }
    setApplyingUpdate(true);
    setUpdateError(null);
    setUpdateResult(null);
    ignoredUpdateIdRef.current = updateOutput?.updateId ?? null;
    setUpdateOutput(null);
    setUpdateRestartOutput("");
    followUpdateOutputRef.current = true;
    try {
      const response = await updateCodexDeckDaemon({
        method: updateMethod,
        sourceRoot: updateMethod === "source" ? sourceRoot.trim() : undefined,
      });
      await getCodexDeckUpdateOutput()
        .then(receiveUpdateOutput)
        .catch(() => {});
      setUpdateResult(`${response.message} Restarting the daemon.`);
      setUpdateRestartOutput("Waiting for the daemon to restart…\n");
      await waitForDaemonRestart(response);
    } catch (applyError) {
      const message =
        applyError instanceof Error ? applyError.message : String(applyError);
      const output = await getCodexDeckUpdateOutput().catch(() => null);
      if (output) {
        receiveUpdateOutput(output);
      }
      setUpdateError(message);
      setUpdateRestartOutput(
        output?.updateId && output.updateId !== ignoredUpdateIdRef.current
          ? ""
          : `Update failed: ${message}\n`,
      );
    } finally {
      setApplyingUpdate(false);
    }
  };

  const npmActionAvailable = Boolean(
    updateStatus?.npm.checked &&
    (updateStatus.npm.updateAvailable || updateStatus.updateMethod !== "npm"),
  );

  if (!open) {
    return null;
  }

  const sectionLabel =
    (scope === "main" ? mainSections : homeSections).find(
      (section) => section.id === activeSection,
    )?.label ?? "General";
  const modal = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="codex-deck-config-title"
        data-ai-surface=""
        className="flex h-[100dvh] w-full flex-col overflow-hidden border-zinc-700 bg-zinc-950 shadow-2xl sm:h-[min(48rem,calc(100dvh-2rem))] sm:max-w-5xl sm:rounded-lg sm:border"
      >
        <header className="flex min-h-[64px] items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-900/70 px-4">
          <div className="min-w-0">
            <div
              id="codex-deck-config-title"
              className="text-sm font-semibold text-zinc-100"
            >
              Settings
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-zinc-500">
              {usesHomeEditor
                ? homeEditor.file?.path || currentCodexHome?.label
                : path || "Main Codex home"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <AiButton
              id={
                activePluginPage
                  ? "settings/plugin/" + activePluginPage.id
                  : "settings/" + scope + "/" + activeSection
              }
              title={sectionLabel + " settings"}
              pluginId={activePluginPage?.pluginId}
              source={activePluginPage?.source}
              docPath={
                activePluginPage
                  ? (activePluginPage.ai?.docPath ??
                    `/doc/plugins/${encodeURIComponent(activePluginPage.pluginId)}/config`)
                  : undefined
              }
              {...(activePluginPage
                ? (activePluginPage.ai ??
                  pluginPreset(
                    activePluginPage.title,
                    activePluginPage.description,
                  ))
                : {
                    preset: `Help configure the ${sectionLabel} section of Codex Deck's ${scope} settings. Curl the live settings documentation URL below to verify supported keys, config priority, and HTTP endpoints before suggesting changes. Explain where to make changes and how to verify them. Do not request credentials, or edit config files directly.`,
                    suggestions: [
                      "Explain these settings",
                      "Help me set this up",
                    ],
                  })}
            />
            <button
              type="button"
              onClick={requestReload}
              disabled={usesHomeEditor ? homeDisabled : disabled}
              className="h-8 w-8 rounded border border-zinc-700 bg-zinc-900 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
              title="Reload settings"
              aria-label="Reload settings"
            >
              {(usesHomeEditor ? homeEditor.loading : loading) ? (
                <Loader2 className="mx-auto h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="mx-auto h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={requestClose}
              disabled={closeBusy}
              className="h-8 w-8 rounded text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
              title="Close settings"
              aria-label="Close settings"
            >
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </header>

        {homeSections.length > 0 ? (
          <div
            role="tablist"
            aria-label="Settings scope"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900/40 px-2 py-1.5 sm:px-3"
          >
            {(
              [
                { id: "main", label: "Main settings", dirty: isDirty },
                {
                  id: "home",
                  label: `${providerHome ? "Current chat provider" : agentHome ? "Current agent home" : "Current home settings"} · ${homeLabel}`,
                  dirty: !originHome && homeEditor.isDirty,
                },
              ] as const
            ).map((tab) => {
              const selected = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => requestScope(tab.id)}
                  className={`inline-flex h-8 shrink-0 items-center gap-2 rounded px-3 text-xs font-medium transition-colors ${
                    selected
                      ? "bg-cyan-500/12 text-cyan-200 ring-1 ring-inset ring-cyan-500/25"
                      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                  }`}
                >
                  <span className="max-w-[16rem] truncate">{tab.label}</span>
                  {tab.dirty ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-amber-400"
                      aria-label="Unsaved changes"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900/40 p-2 sm:w-48 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r sm:p-3"
            aria-label="Settings sections"
          >
            {(scope === "home" ? homeSections : mainSections).map((section) => {
              const Icon = section.icon;
              const selected = activeSection === section.id;
              const sectionHasError =
                (section.id === "general" && Boolean(validation.port)) ||
                (section.id === "homes" &&
                  Object.keys(validation.homes).length > 0);
              return (
                <button
                  key={section.id}
                  ref={selected ? currentSectionRef : undefined}
                  type="button"
                  onClick={() => requestSection(section.id)}
                  aria-current={selected ? "page" : undefined}
                  className={`flex h-9 shrink-0 items-center gap-2 rounded px-2.5 text-left text-xs font-medium transition-colors sm:w-full ${
                    selected
                      ? "bg-cyan-500/12 text-cyan-200 ring-1 ring-inset ring-cyan-500/25"
                      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{section.label}</span>
                  {sectionHasError ? (
                    <span className="ml-auto h-1.5 w-1.5 rounded-full bg-red-400" />
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* Appearance lives in this browser, not in the config file. */}
            {(
              usesHomeEditor
                ? homeOverrideSection && homeEditor.loading
                : loading && activeSection !== "appearance"
            ) ? (
              <div className="flex h-full min-h-64 items-center justify-center text-sm text-zinc-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading settings
              </div>
            ) : (
              <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
                {(scope === "main"
                  ? configWarnings
                  : homeOverrideSection
                    ? (homeEditor.file?.warnings ?? [])
                    : []
                ).map((warning) => (
                  <p
                    key={warning}
                    role="status"
                    className="mb-4 text-xs leading-5 text-amber-300"
                  >
                    {warning}
                  </p>
                ))}
                {activePluginPage && deckContext ? (
                  <section
                    aria-label={activePluginPage.title}
                    className="space-y-3"
                  >
                    <SectionHeader title={activePluginPage.title} />
                    {activePluginPage.description ? (
                      <p className="text-xs leading-5 text-zinc-500">
                        {activePluginPage.description}
                      </p>
                    ) : null}
                    <PluginMount
                      key={activePluginPage.key}
                      piece={activePluginPage.component}
                      props={{
                        context: deckContext,
                        active: open,
                        close: () => setActiveSection("general"),
                      }}
                      isolation={activePluginPage.isolation}
                      pluginId={activePluginPage.pluginId}
                      className="min-w-0"
                    />
                  </section>
                ) : null}
                {activeSection === "general" ? (
                  <div>
                    <SectionHeader
                      title="Server"
                      badge={<StatusBadge tone="restart">Restart</StatusBadge>}
                    />
                    <div className="grid gap-5 py-5 sm:grid-cols-2">
                      <Field
                        label="Port"
                        error={validation.port}
                        badge={
                          <StatusBadge tone="restart">Restart</StatusBadge>
                        }
                      >
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          inputMode="numeric"
                          value={config.port}
                          onChange={(event) =>
                            updateStructuredConfig({
                              ...config,
                              port: event.target.value,
                            })
                          }
                          disabled={disabled}
                          placeholder="12001"
                          className={INPUT_CLASS}
                        />
                      </Field>
                      {mainCodexHome ? (
                        <Field label="Main Codex home">
                          <input
                            type="text"
                            value={mainCodexHome.path}
                            readOnly
                            spellCheck={false}
                            className={`${INPUT_CLASS} font-mono text-xs`}
                          />
                          <span className="mt-1.5 block text-[11px] leading-4 text-zinc-500">
                            {MAIN_HOME_SOURCE_LABELS[mainCodexHome.source]}.
                            Change it with --dir or CODEX_HOME, then restart.
                          </span>
                        </Field>
                      ) : null}
                    </div>
                    <div className="divide-y divide-zinc-800 border-y border-zinc-800">
                      <div className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_15rem] sm:items-center">
                        <div className="flex items-center gap-2 text-sm text-zinc-200">
                          Development CORS
                          <StatusBadge tone="restart">Restart</StatusBadge>
                        </div>
                        <OptionalBooleanControl
                          label="Development CORS"
                          value={config.dev}
                          disabled={disabled}
                          onChange={(value) =>
                            updateStructuredConfig({ ...config, dev: value })
                          }
                        />
                      </div>
                      <div className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_15rem] sm:items-center">
                        <div className="flex items-center gap-2 text-sm text-zinc-200">
                          Open browser on startup
                          <StatusBadge tone="restart">Restart</StatusBadge>
                        </div>
                        <OptionalBooleanControl
                          label="Open browser on startup"
                          value={config.open}
                          disabled={disabled}
                          onChange={(value) =>
                            updateStructuredConfig({ ...config, open: value })
                          }
                        />
                      </div>
                    </div>
                  </div>
                ) : null}

                {activeSection === "general" ? (
                  <ProcessRefreshSettings inputClassName={INPUT_CLASS} />
                ) : null}

                {activeSection === "appearance" ? (
                  <AppearanceSettings theme={props.theme} />
                ) : null}

                {activeSection === "hover" ? (
                  <div>
                    <SectionHeader
                      title="Floating tip"
                      badge={<StatusBadge tone="live">Applies now</StatusBadge>}
                      action={
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            updateStructuredConfig({
                              ...config,
                              conversationHover: {
                                ...DEFAULT_CONVERSATION_HOVER_SETTINGS,
                              },
                            })
                          }
                          className="text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
                        >
                          Reset defaults
                        </button>
                      }
                    />
                    <p className="py-4 text-xs leading-5 text-zinc-500">
                      Choose the details shown when hovering over a message.
                      Only available values appear. Changes apply to all
                      connected tabs and devices.
                    </p>
                    <label className="flex items-center gap-3 border-b border-zinc-800 pb-4 text-sm text-zinc-200">
                      <input
                        type="checkbox"
                        checked={
                          config.conversationHover.enabled ??
                          effectiveHoverSettings.enabled
                        }
                        disabled={disabled}
                        onChange={(event) =>
                          updateStructuredConfig({
                            ...config,
                            conversationHover: {
                              ...config.conversationHover,
                              enabled: event.target.checked,
                            },
                          })
                        }
                        className="h-4 w-4 accent-cyan-600"
                      />
                      Show floating tip
                    </label>
                    {[
                      ...new Set(
                        CONVERSATION_HOVER_FIELDS.map((field) => field.group),
                      ),
                    ].map((group) => (
                      <fieldset
                        key={group}
                        className="py-4"
                        disabled={
                          disabled ||
                          !(
                            config.conversationHover.enabled ??
                            effectiveHoverSettings.enabled
                          )
                        }
                      >
                        <legend className="pt-4 text-xs font-semibold text-zinc-300">
                          {group}
                        </legend>
                        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                          {CONVERSATION_HOVER_FIELDS.filter(
                            (field) => field.group === group,
                          ).map((field) => (
                            <label
                              key={field.key}
                              className="flex items-center gap-3 text-xs text-zinc-300 has-disabled:opacity-50"
                            >
                              <input
                                type="checkbox"
                                checked={
                                  config.conversationHover[field.key] ??
                                  effectiveHoverSettings[field.key]
                                }
                                onChange={(event) =>
                                  updateStructuredConfig({
                                    ...config,
                                    conversationHover: {
                                      ...config.conversationHover,
                                      [field.key]: event.target.checked,
                                    },
                                  })
                                }
                                className="h-4 w-4 shrink-0 accent-cyan-600"
                              />
                              {field.label}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                  </div>
                ) : null}

                {activeSection === "translation" ? (
                  <TranslationSettingsSection
                    value={config}
                    onChange={(translation) =>
                      updateStructuredConfig({ ...config, ...translation })
                    }
                    disabled={disabled}
                    providers={props.providers ?? []}
                    scopeWarning={mainScopeWarning("translation")}
                  />
                ) : null}

                {activeSection === "proxy" ? (
                  <ProxySettingsSection
                    value={config.proxy}
                    onChange={(proxy) =>
                      updateStructuredConfig({ ...config, proxy })
                    }
                    disabled={disabled}
                    scopeWarning={mainScopeWarning("proxy")}
                  />
                ) : null}

                {activeSection === "home-translation" && homeEditor.settings ? (
                  <TranslationSettingsSection
                    value={homeEditor.settings}
                    onChange={(translation) =>
                      homeEditor.setSettings({
                        ...homeEditor.settings!,
                        ...translation,
                      })
                    }
                    disabled={homeDisabled}
                    providers={props.providers ?? []}
                    mainSettings={homeMainSettings ?? {}}
                    scopeWarning={homeScopeWarning("translation")}
                  />
                ) : null}

                {activeSection === "home-proxy" && homeEditor.settings ? (
                  <ProxySettingsSection
                    isHome
                    value={homeEditor.settings.proxy}
                    onChange={(proxy) =>
                      homeEditor.setSettings({ ...homeEditor.settings!, proxy })
                    }
                    disabled={homeDisabled}
                    placeholders={{
                      httpProxy:
                        homeMainSettings?.proxy?.httpProxy ??
                        NOT_SET_IN_MAIN_SETTINGS,
                      httpsProxy:
                        homeMainSettings?.proxy?.httpsProxy ??
                        NOT_SET_IN_MAIN_SETTINGS,
                      noProxy:
                        homeMainSettings?.proxy?.noProxy ??
                        NOT_SET_IN_MAIN_SETTINGS,
                    }}
                    scopeWarning={homeScopeWarning("proxy")}
                  />
                ) : null}

                {activeSection === "provider-proxy" && providerHome ? (
                  <div>
                    <SectionHeader
                      title="Proxy"
                      badge={<StatusBadge tone="live">Applies now</StatusBadge>}
                    />
                    <p className="mt-3 text-xs leading-5 text-zinc-500">
                      {providerHome.label}’s chat, translation and model listing
                      go through this proxy.
                    </p>
                    <ProviderProxySettings
                      key={providerHome.id}
                      provider={providerHome}
                      onSaved={props.onProviderSaved}
                    />
                  </div>
                ) : null}

                {activeSection === "agent-general" && agentHome ? (
                  <div>
                    <AgentIdleSettings
                      key={agentHome.id}
                      agentId={agentHome.agentId!}
                      onSaved={props.onAgentsSaved}
                    />
                  </div>
                ) : null}

                {activeSection === "agent-proxy" && agentHome ? (
                  <div>
                    <AgentProxySettings
                      key={agentHome.id}
                      agentId={agentHome.agentId!}
                      onSaved={props.onAgentsSaved}
                    />
                  </div>
                ) : null}

                {activeSection === "agent-env" && agentHome ? (
                  <div>
                    <AgentEnvironmentSettings
                      key={agentHome.id}
                      agentId={agentHome.agentId!}
                      onSaved={props.onAgentsSaved}
                    />
                  </div>
                ) : null}

                {activeSection === "homes" ? (
                  <div>
                    <SectionHeader
                      title="Chat providers"
                      badge={<StatusBadge tone="live">Applies now</StatusBadge>}
                      action={
                        <button
                          type="button"
                          onClick={() => setAddingProvider(true)}
                          disabled={disabled || addingProvider}
                          aria-expanded={addingProvider}
                          className={ADD_BUTTON_CLASS}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add provider
                        </button>
                      }
                    />
                    <LlmProviderSettings
                      adding={addingProvider}
                      onClose={() => setAddingProvider(false)}
                      providers={props.providers ?? []}
                      onSaved={props.onProviderSaved}
                      onRemoved={props.onProviderRemoved}
                    />
                    {props.agentsEnabled && (
                      <AgentSettings
                        key={String(open)}
                        addOnOpen={open && addAgentOnOpen}
                        onSaved={props.onAgentsSaved}
                      />
                    )}
                    <SectionHeader
                      title="Additional Codex homes"
                      badge={<StatusBadge tone="live">Applies now</StatusBadge>}
                      action={
                        <button
                          type="button"
                          onClick={editor.addHome}
                          disabled={disabled}
                          className={ADD_BUTTON_CLASS}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add home
                        </button>
                      }
                    />
                    <div className="space-y-3 py-5">
                      {config.codexHomes.length === 0 ? (
                        <EmptySettingsList icon={FolderCog}>
                          No additional homes
                        </EmptySettingsList>
                      ) : (
                        config.codexHomes.map((home, index) => {
                          const homeErrors = validation.homes[index] ?? [];
                          return (
                            <div
                              key={index}
                              className={`${SETTINGS_CARD} ${
                                homeErrors.length > 0
                                  ? "border-red-500/45"
                                  : "border-zinc-800"
                              }`}
                            >
                              <div className="grid gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_2rem]">
                                <Field label="Home ID">
                                  <input
                                    type="text"
                                    ref={
                                      index === homeToFocus
                                        ? newHomeIdInputRef
                                        : undefined
                                    }
                                    value={home.id}
                                    onChange={(event) => {
                                      const codexHomes = [...config.codexHomes];
                                      codexHomes[index] = {
                                        ...home,
                                        id: event.target.value,
                                      };
                                      updateStructuredConfig({
                                        ...config,
                                        codexHomes,
                                      });
                                    }}
                                    disabled={disabled}
                                    placeholder="work"
                                    spellCheck={false}
                                    className={`${INPUT_CLASS} font-mono text-xs`}
                                  />
                                </Field>
                                <Field label="Label">
                                  <input
                                    type="text"
                                    value={home.label}
                                    onChange={(event) => {
                                      const codexHomes = [...config.codexHomes];
                                      codexHomes[index] = {
                                        ...home,
                                        label: event.target.value,
                                      };
                                      updateStructuredConfig({
                                        ...config,
                                        codexHomes,
                                      });
                                    }}
                                    disabled={disabled}
                                    placeholder="Work"
                                    className={INPUT_CLASS}
                                  />
                                </Field>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateStructuredConfig({
                                      ...config,
                                      codexHomes: config.codexHomes.filter(
                                        (_, candidateIndex) =>
                                          candidateIndex !== index,
                                      ),
                                    })
                                  }
                                  disabled={disabled}
                                  className={`mt-[22px] ${REMOVE_BUTTON}`}
                                  title="Remove Codex home"
                                  aria-label="Remove Codex home"
                                >
                                  <Trash2 className="mx-auto h-4 w-4" />
                                </button>
                              </div>
                              <div className="mt-3">
                                <Field label="Directory path">
                                  <input
                                    type="text"
                                    value={home.path}
                                    onChange={(event) => {
                                      const codexHomes = [...config.codexHomes];
                                      codexHomes[index] = {
                                        ...home,
                                        path: event.target.value,
                                      };
                                      updateStructuredConfig({
                                        ...config,
                                        codexHomes,
                                      });
                                    }}
                                    disabled={disabled}
                                    placeholder="/path/to/codex-home"
                                    spellCheck={false}
                                    className={`${INPUT_CLASS} font-mono text-xs`}
                                  />
                                </Field>
                              </div>
                              {homeErrors.length > 0 ? (
                                <div
                                  className="mt-2 text-[11px] text-red-300"
                                  role="alert"
                                >
                                  {homeErrors.join(" ")}
                                </div>
                              ) : null}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ) : null}

                {activeSection === "remote" ? (
                  <div>
                    <SectionHeader
                      title="Remote connection"
                      badge={<StatusBadge tone="restart">Restart</StatusBadge>}
                    />
                    <div className="grid gap-5 py-5 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <Field label="Server URL">
                          <input
                            type="url"
                            value={config.remote.serverUrl}
                            onChange={(event) =>
                              updateRemote("serverUrl", event.target.value)
                            }
                            disabled={disabled}
                            placeholder="https://your-server-host"
                            spellCheck={false}
                            className={INPUT_CLASS}
                          />
                        </Field>
                      </div>
                      <Field label="Username">
                        <input
                          type="text"
                          value={config.remote.username}
                          onChange={(event) =>
                            updateRemote("username", event.target.value)
                          }
                          disabled={disabled}
                          autoComplete="off"
                          className={INPUT_CLASS}
                        />
                      </Field>
                      <Field label="Password">
                        <SecretInput
                          label="password"
                          value={config.remote.password}
                          onChange={(value) => updateRemote("password", value)}
                          disabled={disabled}
                        />
                      </Field>
                      <Field label="Setup token">
                        <SecretInput
                          label="setup token"
                          value={config.remote.setupToken}
                          onChange={(value) =>
                            updateRemote("setupToken", value)
                          }
                          disabled={disabled}
                        />
                      </Field>
                      <Field label="Machine ID">
                        <input
                          type="text"
                          value={config.remote.machineId}
                          onChange={(event) =>
                            updateRemote("machineId", event.target.value)
                          }
                          disabled={disabled}
                          spellCheck={false}
                          className={`${INPUT_CLASS} font-mono text-xs`}
                        />
                      </Field>
                      <Field label="Pinned realm ID">
                        <input
                          type="text"
                          value={config.remote.pinnedRealmId}
                          onChange={(event) =>
                            updateRemote("pinnedRealmId", event.target.value)
                          }
                          disabled={disabled}
                          spellCheck={false}
                          className={`${INPUT_CLASS} font-mono text-xs`}
                        />
                      </Field>
                      <Field label="Pinned OPAQUE server key">
                        <SecretInput
                          label="OPAQUE server key"
                          value={config.remote.pinnedOpaqueServerKey}
                          onChange={(value) =>
                            updateRemote("pinnedOpaqueServerKey", value)
                          }
                          disabled={disabled}
                        />
                      </Field>
                    </div>
                  </div>
                ) : null}

                {activeSection === "updates" ? (
                  <div>
                    <SectionHeader
                      title={
                        updateStatus?.windowsTray
                          ? "Windows updates"
                          : "Daemon updates"
                      }
                      badge={
                        updateStatus?.restartSupported ? (
                          <StatusBadge tone="live">Live restart</StatusBadge>
                        ) : null
                      }
                      action={
                        <button
                          type="button"
                          onClick={() => {
                            setUpdateStatus(null);
                            setUpdateError(null);
                            setUpdateResult(null);
                          }}
                          disabled={updateBusy}
                          className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Refresh
                        </button>
                      }
                    />

                    {loadingUpdateStatus ? (
                      <div className="flex min-h-64 items-center justify-center text-sm text-zinc-500">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Loading update status
                      </div>
                    ) : updateStatus ? (
                      <div className="space-y-4 py-5">
                        {!updateStatus.restartSupported &&
                        updateStatus.unavailableReason ? (
                          <div className="flex gap-2 rounded border border-amber-500/35 bg-amber-500/10 p-3 text-xs leading-5 text-amber-200">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <span>{updateStatus.unavailableReason}</span>
                          </div>
                        ) : null}

                        <div className="grid gap-3 sm:grid-cols-2">
                          <button
                            type="button"
                            onClick={() => setUpdateMethod("npm")}
                            disabled={updateBusy}
                            aria-pressed={updateMethod === "npm"}
                            className={`rounded-md border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                              updateMethod === "npm"
                                ? "border-cyan-500/55 bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/20"
                                : "border-zinc-800 bg-zinc-900/45 hover:border-zinc-700"
                            }`}
                          >
                            <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                              <Package className="h-4 w-4 text-cyan-300" />
                              npm release
                            </span>
                            <span className="mt-2 block text-xs leading-5 text-zinc-500">
                              Check for the latest npm release, install it in a
                              separate folder and restart Codex Deck.
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setUpdateMethod("source")}
                            disabled={updateBusy}
                            aria-pressed={updateMethod === "source"}
                            className={`rounded-md border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                              updateMethod === "source"
                                ? "border-cyan-500/55 bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/20"
                                : "border-zinc-800 bg-zinc-900/45 hover:border-zinc-700"
                            }`}
                          >
                            <span className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                              <GitBranch className="h-4 w-4 text-cyan-300" />
                              Source project
                            </span>
                            <span className="mt-2 block text-xs leading-5 text-zinc-500">
                              Build the source currently on disk and restart
                              without a version check.
                            </span>
                          </button>
                        </div>

                        {updateMethod === "npm" ? (
                          <div className="rounded-md border border-zinc-800 bg-zinc-900/35 p-4">
                            <div className="grid gap-3 text-xs sm:grid-cols-2">
                              <div>
                                <div className="text-zinc-500">
                                  Running version
                                </div>
                                <div className="mt-1 font-mono text-zinc-200">
                                  {updateStatus.currentVersion}
                                </div>
                              </div>
                              <div>
                                <div className="text-zinc-500">
                                  Latest npm version
                                </div>
                                <div className="mt-1 font-mono text-zinc-200">
                                  {updateStatus.npm.latestVersion ??
                                    "Not checked"}
                                </div>
                              </div>
                            </div>
                            {updateStatus.npm.checked ? (
                              <div className="mt-3 text-xs text-zinc-400">
                                {updateStatus.npm.updateAvailable
                                  ? "A newer npm release is available."
                                  : updateStatus.updateMethod === "npm"
                                    ? "This daemon is using the latest npm release."
                                    : "The npm release is current; you can still switch this source-managed daemon to it."}
                              </div>
                            ) : null}
                            <div className="mt-4 flex flex-wrap justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => void handleCheckNpmUpdate()}
                                disabled={updateBusy}
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-3 text-xs text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {checkingUpdate ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <RefreshCw className="h-3.5 w-3.5" />
                                )}
                                {checkingUpdate
                                  ? "Checking"
                                  : "Check for updates"}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDaemonUpdate()}
                                disabled={
                                  updateBusy ||
                                  !updateStatus.restartSupported ||
                                  !npmActionAvailable
                                }
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-cyan-600/70 bg-cyan-600/25 px-3 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-600/35 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {applyingUpdate ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Download className="h-3.5 w-3.5" />
                                )}
                                {applyingUpdate
                                  ? "Updating and restarting"
                                  : updateStatus.updateMethod === "npm"
                                    ? "Update and restart"
                                    : "Switch to npm and restart"}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="rounded-md border border-zinc-800 bg-zinc-900/35 p-4">
                            <Field label="Source project root">
                              <input
                                type="text"
                                value={sourceRoot}
                                onChange={(event) => {
                                  setSourceRoot(event.target.value);
                                  setUpdateError(null);
                                  setUpdateResult(null);
                                }}
                                disabled={updateBusy}
                                placeholder={
                                  updateStatus.defaultSourceRoot ||
                                  (updateStatus.windowsTray
                                    ? "C:\\source\\codex-deck"
                                    : "")
                                }
                                spellCheck={false}
                                className={`${INPUT_CLASS} font-mono text-xs`}
                              />
                            </Field>
                            <div className="mt-2 text-[11px] leading-4 text-zinc-500">
                              {updateStatus.windowsTray ? (
                                <>
                                  Choose a trusted Codex Deck checkout. The tray
                                  app builds a local copy with pnpm, leaving the
                                  original folder untouched. Finish active turns
                                  before restarting.
                                </>
                              ) : (
                                <>
                                  Defaults to the directory where{" "}
                                  <code className="text-zinc-400">
                                    codex-deck-daemon start
                                  </code>{" "}
                                  was run. The update runs a frozen pnpm install
                                  and builds the project before switching the
                                  daemon to this root.
                                </>
                              )}
                            </div>
                            <div className="mt-4 flex justify-end">
                              <button
                                type="button"
                                onClick={() => void handleDaemonUpdate()}
                                disabled={
                                  updateBusy ||
                                  !updateStatus.restartSupported ||
                                  !sourceRoot.trim()
                                }
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-cyan-600/70 bg-cyan-600/25 px-3 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-600/35 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {applyingUpdate ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <GitBranch className="h-3.5 w-3.5" />
                                )}
                                {applyingUpdate
                                  ? "Building and restarting"
                                  : "Build source and restart"}
                              </button>
                            </div>
                          </div>
                        )}

                        {applyingUpdate ||
                        updateOutput ||
                        updateRestartOutput ? (
                          <Field label="Build and restart output">
                            <textarea
                              ref={updateOutputRef}
                              readOnly
                              value={
                                (updateOutput
                                  ? `${updateOutput.truncated ? "[Earlier output omitted]\n" : ""}${updateOutput.output}`
                                  : applyingUpdate
                                    ? "Starting update…\n"
                                    : "") + updateRestartOutput
                              }
                              aria-label="Build and restart output"
                              spellCheck={false}
                              onScroll={(event) => {
                                const textarea = event.currentTarget;
                                followUpdateOutputRef.current =
                                  textarea.scrollHeight -
                                    textarea.scrollTop -
                                    textarea.clientHeight <
                                  32;
                              }}
                              className="h-64 min-h-40 w-full resize-y rounded border border-zinc-700 bg-zinc-900/35 px-3 py-2.5 font-mono text-xs leading-5 text-zinc-200 outline-none focus:border-cyan-500"
                            />
                          </Field>
                        ) : null}

                        {updateError ? (
                          <div
                            className="rounded border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs text-red-300"
                            role="alert"
                          >
                            {updateError}
                          </div>
                        ) : null}
                        {updateResult ? (
                          <div className="flex gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-xs leading-5 text-emerald-300">
                            {applyingUpdate ? (
                              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
                            ) : (
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                            )}
                            <span>{updateResult}</span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {activeSection === "advanced" ? (
                  <div>
                    <SectionHeader title="TOML" />
                    <div className="py-5">
                      <label className="block">
                        <span className="sr-only">Config TOML</span>
                        <textarea
                          value={content}
                          onChange={(event) =>
                            editor.setContent(event.target.value)
                          }
                          disabled={disabled}
                          spellCheck={false}
                          autoCapitalize="off"
                          autoCorrect="off"
                          className="h-[min(55vh,31rem)] min-h-80 w-full resize-y rounded border border-zinc-700 bg-zinc-950 px-3 py-3 font-mono text-xs leading-5 text-zinc-100 outline-none transition-colors focus:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                      </label>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {(activeError || activeResult) && (
          <div className="border-t border-zinc-800 px-4 py-2.5 text-xs sm:px-5">
            {activeError ? (
              <div className="text-red-300" role="alert">
                {activeError}
              </div>
            ) : activeResult ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-400">
                <span className="inline-flex items-center gap-1.5 text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Settings applied
                </span>
                {activeResult.appliedKeys.length > 0 ? (
                  <span>
                    Applied now: {activeResult.appliedKeys.join(", ")}
                  </span>
                ) : null}
                {activeResult.restartRequiredKeys.length > 0 ? (
                  <span className="text-amber-300">
                    Restart: {activeResult.restartRequiredKeys.join(", ")}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        <footer className="flex min-h-[58px] items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-900/70 px-4">
          <div className="min-w-0 text-[11px] text-zinc-500">
            {usesOwnSave
              ? "This section saves with its own button."
              : usesHomeEditor
                ? homeEditor.isDirty
                  ? "Unsaved changes"
                  : "No changes"
                : hasBlockingValidation
                  ? `${validation.count} setting${validation.count === 1 ? "" : "s"} need attention`
                  : isDirty
                    ? "Unsaved changes"
                    : activeSection === "appearance"
                      ? "Appearance saves automatically."
                      : "No changes"}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              disabled={closeBusy}
              className="h-8 rounded border border-zinc-700 bg-zinc-900 px-3 text-xs text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() =>
                usesHomeEditor ? void homeEditor.apply() : void handleApply()
              }
              disabled={
                usesOwnSave ||
                (usesHomeEditor
                  ? homeDisabled ||
                    !homeEditor.file?.revision ||
                    !homeEditor.isDirty
                  : disabled ||
                    !editor.file?.revision ||
                    !isDirty ||
                    hasBlockingValidation)
              }
              className="inline-flex h-8 items-center gap-1.5 rounded border border-cyan-600/70 bg-cyan-600/25 px-3 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-600/35 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {activeSaving ? "Applying" : "Apply changes"}
            </button>
          </div>
        </footer>
      </div>
      {unsaved.dialog}
    </div>
  );
  // Section editors (provider forms, plugin views) report into `unsaved`.
  return (
    <UnsavedChangesScope scope={unsaved.scope}>{modal}</UnsavedChangesScope>
  );
}
