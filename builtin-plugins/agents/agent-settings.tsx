import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Bot, Pencil, Plus, Save, Trash2 } from "lucide-react";
import {
  ADD_BUTTON_CLASS,
  EmptySettingsList,
  Field,
  INPUT_CLASS,
  REMOVE_BUTTON,
  SETTINGS_BUTTON,
  SETTINGS_CARD,
  SectionHeader,
  StatusBadge,
} from "../../web/components/settings-fields";
import { useUnsavedChangesGuard } from "../../web/hooks/use-unsaved-changes";
import { ProxyChoice } from "../../web/components/proxy-choice";
import type { ProxyMode } from "../../api/proxy-url";
import { AGENT_CATALOG, catalogEntry } from "./catalog";
import { loadAgentsState, saveAgentsSettings } from "./store";
import {
  CUSTOM_AGENT_TYPE,
  DEFAULT_AGENT_IDLE_MINUTES,
  MAX_AGENT_IDLE_MINUTES,
  type AgentDescriptor,
  type AgentHomeSetting,
  type AgentsSettings,
  type AgentsState,
} from "./types";

/** Arguments as typed: split on spaces, "double quotes" keep spaces. */
export function splitArgs(text: string): string[] {
  const args: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (const match of text.matchAll(pattern))
    args.push(
      match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : match[2]!,
    );
  return args;
}

export function joinArgs(args: readonly string[]): string {
  return args
    .map((arg) =>
      /[\s"]/.test(arg) || !arg ? `"${arg.replace(/(["\\])/g, "\\$1")}"` : arg,
    )
    .join(" ");
}

function envText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
}

function parseEnvText(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals <= 0) env[trimmed] = "";
    else env[trimmed.slice(0, equals).trim()] = trimmed.slice(equals + 1);
  }
  return env;
}

const MONO_INPUT = `${INPUT_CLASS} font-mono text-xs`;
const TEXTAREA = `${INPUT_CLASS} h-auto min-h-[4.5rem] py-2 font-mono text-xs`;
const FIRST_TYPE = AGENT_CATALOG[0]!.id;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Save = (
  change: (settings: AgentsSettings) => AgentsSettings,
) => Promise<void>;

interface Draft {
  id: string;
  label: string;
  type: string;
  path: string;
  command: string;
  args: string;
  homeEnv: string;
}

function draftOf(home?: AgentHomeSetting): Draft {
  return {
    id: home?.id ?? "",
    label: home?.label ?? "",
    type: home?.type ?? FIRST_TYPE,
    path: home?.path ?? "",
    command: home?.command ?? "",
    args: joinArgs(home?.args ?? []),
    homeEnv: home?.homeEnv ?? "",
  };
}

/** An agent home's form, laid out like a chat provider's. */
function AgentHomeForm({
  existing,
  onSave,
  onClose,
}: {
  existing?: AgentHomeSetting;
  onSave: Save;
  onClose: () => void;
}) {
  const initial = useMemo(() => draftOf(existing), [existing]);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const unsaved = useUnsavedChangesGuard(
    !saving && JSON.stringify(draft) !== JSON.stringify(initial),
  );
  const custom = draft.type === CUSTOM_AGENT_TYPE;
  const entry = custom ? undefined : catalogEntry(draft.type);
  const homeEnv = custom ? draft.homeEnv.trim() : (entry?.homeEnv ?? "");
  const typeName = custom ? "This agent" : (entry?.name ?? draft.type);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const home: AgentHomeSetting = {
      id: draft.id.trim(),
      label: draft.label.trim(),
      type: draft.type,
      path: homeEnv ? draft.path.trim() : "",
      // Set in Settings › Current agent home › Environment.
      env: existing?.env ?? {},
      command: custom ? draft.command.trim() : "",
      args: custom ? splitArgs(draft.args) : [],
      homeEnv: custom ? homeEnv : "",
      // The remembered sign-in method stays while the type stays.
      ...(existing?.authMethod && existing.type === draft.type
        ? { authMethod: existing.authMethod }
        : {}),
      // Set in Settings › Current agent home › General.
      ...(existing?.idleMinutes !== undefined
        ? { idleMinutes: existing.idleMinutes }
        : {}),
      // Set in Settings › Current agent home › Proxy.
      ...(existing?.proxyMode ? { proxyMode: existing.proxyMode } : {}),
      ...(existing?.proxyUrl ? { proxyUrl: existing.proxyUrl } : {}),
    };
    try {
      await onSave((settings) => ({
        homes: existing
          ? settings.homes.map((item) =>
              item.id === existing.id ? home : item,
            )
          : [...settings.homes, home],
      }));
      onClose();
    } catch (saveError) {
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field label="Home ID">
          <input
            autoFocus={!existing}
            required
            value={draft.id}
            disabled={!!existing}
            onChange={(event) => setDraft({ ...draft, id: event.target.value })}
            placeholder="claude-work"
            autoCapitalize="none"
            spellCheck={false}
            className={MONO_INPUT}
          />
        </Field>
        <Field label="Label">
          <input
            required
            value={draft.label}
            onChange={(event) =>
              setDraft({ ...draft, label: event.target.value })
            }
            placeholder="Claude work"
            className={INPUT_CLASS}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Agent type">
            <select
              value={draft.type}
              onChange={(event) =>
                setDraft({ ...draft, type: event.target.value })
              }
              className={`${INPUT_CLASS} px-2`}
            >
              {AGENT_CATALOG.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              <option value={CUSTOM_AGENT_TYPE}>Custom</option>
            </select>
          </Field>
          <p className="mt-1.5 text-[11px] text-zinc-500">
            {custom
              ? "Any agent that speaks ACP on stdio: give its command and the arguments that start ACP mode."
              : `${entry?.description ?? ""}${entry?.install ? ` ${entry.install}` : ""}`}
          </p>
        </div>
        {custom && (
          <>
            <Field label="Command">
              <input
                required
                value={draft.command}
                onChange={(event) =>
                  setDraft({ ...draft, command: event.target.value })
                }
                placeholder="my-agent or /path/to/my-agent"
                autoCapitalize="none"
                spellCheck={false}
                className={MONO_INPUT}
              />
            </Field>
            <Field label="Arguments that start ACP">
              <input
                value={draft.args}
                onChange={(event) =>
                  setDraft({ ...draft, args: event.target.value })
                }
                placeholder="acp"
                autoCapitalize="none"
                spellCheck={false}
                className={MONO_INPUT}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Home variable (optional)">
                <input
                  value={draft.homeEnv}
                  onChange={(event) =>
                    setDraft({ ...draft, homeEnv: event.target.value })
                  }
                  placeholder="MY_AGENT_HOME"
                  autoCapitalize="none"
                  spellCheck={false}
                  className={MONO_INPUT}
                />
              </Field>
            </div>
          </>
        )}
        <div className="sm:col-span-2">
          <Field label="Directory path">
            <input
              value={homeEnv ? draft.path : ""}
              disabled={!homeEnv}
              onChange={(event) =>
                setDraft({ ...draft, path: event.target.value })
              }
              placeholder={
                homeEnv
                  ? `Default home${entry?.defaultHome ? ` (${entry.defaultHome})` : ""}`
                  : "No home setting"
              }
              spellCheck={false}
              className={MONO_INPUT}
            />
          </Field>
          <p className="mt-1.5 text-[11px] text-zinc-500">
            {homeEnv ? (
              <>
                Set through <code className="font-mono">{homeEnv}</code>. Leave
                it empty for the agent's default home.
              </>
            ) : custom ? (
              "Give a home variable to choose a folder."
            ) : (
              `${typeName} has no home setting: it always keeps its sign-in and sessions in its own folder, and Codex Deck does not move it by changing HOME.`
            )}
          </p>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className={`${SETTINGS_BUTTON} inline-flex items-center gap-1.5`}
        >
          <Save size={14} />
          {saving ? "Saving..." : "Save agent home"}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => unsaved.requestLeave(onClose)}
          className={SETTINGS_BUTTON}
        >
          Cancel
        </button>
      </div>
      {unsaved.dialog}
    </form>
  );
}

function SavedAgentHome({
  home,
  agent,
  onSave,
}: {
  home: AgentHomeSetting;
  agent: AgentDescriptor | undefined;
  onSave: Save;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "remove">("view");
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setRemoving(true);
    setError("");
    try {
      await onSave((settings) => ({
        homes: settings.homes.filter((item) => item.id !== home.id),
      }));
    } catch (removeError) {
      setError(errorText(removeError));
    } finally {
      setRemoving(false);
    }
  }
  return (
    <div className={`${SETTINGS_CARD} border-zinc-800`}>
      {mode === "edit" ? (
        <AgentHomeForm
          existing={home}
          onSave={onSave}
          onClose={() => setMode("view")}
        />
      ) : (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="break-words text-sm font-medium text-zinc-100">
              {home.label}
            </div>
            <div className="break-all font-mono text-xs text-zinc-400">
              {agent?.typeName ?? home.type} ·{" "}
              {home.path || (agent?.homeEnv ? "default home" : "own folder")}
            </div>
            {agent && !agent.available && (
              <div className="break-words text-xs text-amber-300/80">
                {agent.unavailableReason}
              </div>
            )}
          </div>
          {mode === "view" && (
            <>
              <button
                type="button"
                aria-label={`Edit ${home.label}`}
                title="Edit agent home"
                onClick={() => setMode("edit")}
                className="h-9 w-8 shrink-0 rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Pencil className="mx-auto h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label={`Remove ${home.label}`}
                title="Remove agent home"
                onClick={() => setMode("remove")}
                className={REMOVE_BUTTON}
              >
                <Trash2 className="mx-auto h-4 w-4" />
              </button>
            </>
          )}
        </div>
      )}
      {mode === "remove" && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-zinc-300">
            Remove this agent home? Its sessions stay in the agent's own store.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={removing}
              onClick={() => void remove()}
              className={`${SETTINGS_BUTTON} text-red-300`}
            >
              Remove agent home
            </button>
            <button
              type="button"
              disabled={removing}
              className={SETTINGS_BUTTON}
              onClick={() => setMode("view")}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function idleText(minutes: number | undefined): string {
  return String(minutes ?? DEFAULT_AGENT_IDLE_MINUTES);
}

/** The minutes typed, or null when they are not a valid idle time. */
function parseIdleText(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const minutes = Number(trimmed);
  return minutes <= MAX_AGENT_IDLE_MINUTES ? minutes : null;
}

/**
 * Settings › Current agent home › General: how long the home's agent
 * process may go unused before Codex Deck stops it. Read again by every
 * Codex Deck process each minute, so a change applies to a running agent
 * without restarting it.
 */
export function AgentIdleSettings({
  agentId,
  onSaved,
}: {
  agentId: string;
  onSaved?: () => void;
}) {
  const [home, setHome] = useState<AgentHomeSetting | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    loadAgentsState().then(
      (loaded) => {
        if (!active) return;
        const found =
          loaded.settings.homes.find((item) => item.id === agentId) ?? null;
        setHome(found);
        setText(idleText(found?.idleMinutes));
        if (!found) setLoadError("This agent home is no longer saved.");
      },
      (failure: unknown) => {
        if (active) setLoadError(errorText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [agentId]);
  const savedText = idleText(home?.idleMinutes);
  const minutes = parseIdleText(text);
  const unsaved = useUnsavedChangesGuard(
    !saving && !!home && text.trim() !== savedText,
  );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (minutes === null) {
      setError(
        `Give whole minutes from 0 to ${MAX_AGENT_IDLE_MINUTES} (0 keeps it running).`,
      );
      return;
    }
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const current = (await loadAgentsState()).settings;
      if (!current.homes.some((item) => item.id === agentId))
        throw new Error("This agent home is no longer saved.");
      const next = await saveAgentsSettings({
        homes: current.homes.map((item) =>
          item.id === agentId ? { ...item, idleMinutes: minutes } : item,
        ),
      });
      const updated =
        next.settings.homes.find((item) => item.id === agentId) ?? null;
      setHome(updated);
      setText(idleText(updated?.idleMinutes ?? minutes));
      setSaved(true);
      onSaved?.();
    } catch (saveError) {
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <SectionHeader
        title="Idle stop"
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
      />
      {!home ? (
        <p className="py-5 text-xs text-zinc-400">
          {loadError ?? "Loading the agent home…"}
        </p>
      ) : (
        <form onSubmit={save} className="space-y-3 py-5">
          <fieldset disabled={saving} className="min-w-0">
            <Field label="Stop the agent after this many idle minutes">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_AGENT_IDLE_MINUTES}
                step={1}
                required
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setSaved(false);
                  setError("");
                }}
                className={`${INPUT_CLASS} max-w-[10rem]`}
              />
            </Field>
            <p className="mt-2 text-xs leading-5 text-zinc-500">
              Codex Deck stops {home.label} when no page has shown or used any
              of its sessions for this long, but never during a running turn.
              Its open sessions close, and a page that shows one again opens it
              again. 0 keeps the agent running until Codex Deck stops. The
              default is {DEFAULT_AGENT_IDLE_MINUTES} minutes.
            </p>
          </fieldset>
          {error && (
            <p role="alert" className="text-xs text-red-300">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || text.trim() === savedText}
              className={`${SETTINGS_BUTTON} inline-flex items-center gap-1.5`}
            >
              <Save size={14} />
              {saving ? "Saving..." : "Save idle stop"}
            </button>
            {saved && (
              <span role="status" className="text-xs text-zinc-400">
                Saved.
              </span>
            )}
          </div>
          {unsaved.dialog}
        </form>
      )}
    </>
  );
}

/** What each proxy choice does for an agent home. */
const AGENT_PROXY_DESCRIPTIONS: Record<ProxyMode, string> = {
  main: "Starts the agent with the HTTP_PROXY, HTTPS_PROXY and NO_PROXY in Main settings → Proxy (none when they are empty), including later changes to them.",
  custom:
    "Starts the agent with HTTP_PROXY and HTTPS_PROXY set to the proxy below: HTTP, HTTPS or SOCKS5, as the agent supports.",
  off: "Starts the agent without HTTP_PROXY, HTTPS_PROXY or ALL_PROXY, even when Main settings or Codex Deck's own environment set them.",
};

/**
 * Settings › Current agent home › Proxy: Main settings' proxy (the
 * default), the home's own, or none. A change restarts the agent once no
 * turn runs; its open sessions open again.
 */
export function AgentProxySettings({
  agentId,
  onSaved,
}: {
  agentId: string;
  onSaved?: () => void;
}) {
  const [home, setHome] = useState<AgentHomeSetting | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<ProxyMode>("main");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const show = (found: AgentHomeSetting | null) => {
    setHome(found);
    setMode(found?.proxyMode ?? "main");
    setUrl(found?.proxyUrl ?? "");
  };
  useEffect(() => {
    let active = true;
    loadAgentsState().then(
      (loaded) => {
        if (!active) return;
        const found =
          loaded.settings.homes.find((item) => item.id === agentId) ?? null;
        show(found);
        if (!found) setLoadError("This agent home is no longer saved.");
      },
      (failure: unknown) => {
        if (active) setLoadError(errorText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [agentId]);
  const savedMode = home?.proxyMode ?? "main";
  const changed =
    !!home &&
    (mode !== savedMode ||
      (mode === "custom" && url.trim() !== (home.proxyUrl ?? "")));
  const unsaved = useUnsavedChangesGuard(!saving && changed);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const current = (await loadAgentsState()).settings;
      if (!current.homes.some((item) => item.id === agentId))
        throw new Error("This agent home is no longer saved.");
      const next = await saveAgentsSettings({
        homes: current.homes.map((item) => {
          if (item.id !== agentId) return item;
          const { proxyMode: _mode, proxyUrl: _url, ...rest } = item;
          return mode === "main"
            ? rest
            : mode === "off"
              ? { ...rest, proxyMode: "off" }
              : { ...rest, proxyMode: "custom", proxyUrl: url.trim() };
        }),
      });
      show(next.settings.homes.find((item) => item.id === agentId) ?? null);
      setSaved(true);
      onSaved?.();
    } catch (saveError) {
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <SectionHeader
        title="Proxy"
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
      />
      {!home ? (
        <p className="py-5 text-xs text-zinc-400">
          {loadError ?? "Loading the agent home…"}
        </p>
      ) : (
        <form onSubmit={save} className="space-y-3 py-5">
          <fieldset
            disabled={saving}
            className="grid min-w-0 gap-3 sm:grid-cols-2"
          >
            <ProxyChoice
              mode={mode}
              url={url}
              descriptions={AGENT_PROXY_DESCRIPTIONS}
              onModeChange={(next) => {
                setMode(next);
                setSaved(false);
              }}
              onUrlChange={(next) => {
                setUrl(next);
                setSaved(false);
              }}
            />
          </fieldset>
          <p className="text-xs leading-5 text-zinc-500">
            {home.label} restarts with a change once no turn is running; its
            open sessions open again. Proxy variables in Environment win over
            this setting.
          </p>
          {error && (
            <p role="alert" className="text-xs text-red-300">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || !changed}
              className={`${SETTINGS_BUTTON} inline-flex items-center gap-1.5`}
            >
              <Save size={14} />
              {saving ? "Saving..." : "Save proxy"}
            </button>
            {saved && (
              <span role="status" className="text-xs text-zinc-400">
                Saved.
              </span>
            )}
          </div>
          {unsaved.dialog}
        </form>
      )}
    </>
  );
}

/**
 * Settings › Current agent home › Environment: the variables the agent
 * starts with. HTTP_PROXY, HTTPS_PROXY and NO_PROXY here win over the
 * home's Proxy setting.
 */
export function AgentEnvironmentSettings({
  agentId,
  onSaved,
}: {
  agentId: string;
  onSaved?: () => void;
}) {
  const [home, setHome] = useState<AgentHomeSetting | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    loadAgentsState().then(
      (loaded) => {
        if (!active) return;
        const found =
          loaded.settings.homes.find((item) => item.id === agentId) ?? null;
        setHome(found);
        setText(envText(found?.env ?? {}));
        if (!found) setLoadError("This agent home is no longer saved.");
      },
      (failure: unknown) => {
        if (active) setLoadError(errorText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [agentId]);
  const savedText = envText(home?.env ?? {});
  const unsaved = useUnsavedChangesGuard(
    !saving && !!home && text !== savedText,
  );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const env = parseEnvText(text);
      const current = (await loadAgentsState()).settings;
      if (!current.homes.some((item) => item.id === agentId))
        throw new Error("This agent home is no longer saved.");
      const next = await saveAgentsSettings({
        homes: current.homes.map((item) =>
          item.id === agentId ? { ...item, env } : item,
        ),
      });
      const updated =
        next.settings.homes.find((item) => item.id === agentId) ?? null;
      setHome(updated);
      setText(envText(updated?.env ?? env));
      setSaved(true);
      onSaved?.();
    } catch (saveError) {
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <SectionHeader
        title="Environment"
        badge={<StatusBadge tone="live">Next start</StatusBadge>}
      />
      {!home ? (
        <p className="py-5 text-xs text-zinc-400">
          {loadError ?? "Loading the agent home…"}
        </p>
      ) : (
        <form onSubmit={save} className="space-y-3 py-5">
          <fieldset disabled={saving} className="min-w-0">
            <Field label="Variables (one NAME=value per line)">
              <textarea
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setSaved(false);
                }}
                spellCheck={false}
                rows={8}
                className={TEXTAREA}
              />
            </Field>
            <p className="mt-2 text-xs leading-5 text-zinc-500">
              {home.label} starts with these variables. HTTP_PROXY, HTTPS_PROXY
              and NO_PROXY here win over its Proxy setting. A running agent
              keeps the old values until it starts again.
            </p>
          </fieldset>
          {error && (
            <p role="alert" className="text-xs text-red-300">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || text === savedText}
              className={`${SETTINGS_BUTTON} inline-flex items-center gap-1.5`}
            >
              <Save size={14} />
              {saving ? "Saving..." : "Save environment"}
            </button>
            {saved && (
              <span role="status" className="text-xs text-zinc-400">
                Saved.
              </span>
            )}
          </div>
          {unsaved.dialog}
        </form>
      )}
    </>
  );
}

/**
 * Agent homes in Settings › Codex homes, beside chat providers and Codex
 * homes: none until the user adds one. Each is saved on its own, as chat
 * providers are; `onSaved` refreshes the home picker.
 */
export function AgentSettings({
  addOnOpen = false,
  onSaved,
}: {
  /** Open with a new agent home's form (the picker's "Add agent home"). */
  addOnOpen?: boolean;
  onSaved?: () => void;
}) {
  const [state, setState] = useState<AgentsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(addOnOpen);
  useEffect(() => {
    let active = true;
    loadAgentsState().then(
      (loaded) => {
        if (active) setState(loaded);
      },
      (failure: unknown) => {
        if (active) setLoadError(errorText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const agents = new Map(
    (state?.agents ?? []).map((agent) => [agent.id, agent]),
  );
  // Each item saves the settings as they are now with its own change.
  const save: Save = async (change) => {
    const current = (await loadAgentsState()).settings;
    const next = await saveAgentsSettings(change(current));
    setState(next);
    onSaved?.();
  };
  const homes = state?.settings.homes ?? [];

  return (
    <>
      <SectionHeader
        title="Agent homes"
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
        action={
          <button
            type="button"
            onClick={() => setAdding(true)}
            disabled={!state || adding}
            aria-expanded={adding}
            className={ADD_BUTTON_CLASS}
          >
            <Plus className="h-3.5 w-3.5" />
            Add agent home
          </button>
        }
      />
      <div className="space-y-3 py-5">
        {!state && (
          <p className="text-xs text-zinc-400">
            {loadError
              ? `Agents are not available: ${loadError}`
              : "Loading agent homes…"}
          </p>
        )}
        {state && !homes.length && !adding && (
          <EmptySettingsList icon={Bot}>No agent homes</EmptySettingsList>
        )}
        {homes.map((home) => (
          <SavedAgentHome
            key={home.id}
            home={home}
            agent={agents.get(home.id)}
            onSave={save}
          />
        ))}
        {adding && state && (
          <div className={`${SETTINGS_CARD} border-zinc-800`}>
            <AgentHomeForm onSave={save} onClose={() => setAdding(false)} />
          </div>
        )}
      </div>
    </>
  );
}
