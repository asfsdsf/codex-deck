/**
 * How the plugins of a home are put together, in the Plugins window: which
 * plugin runs instead of another, what the patch files fix, and an editor for
 * those files (`plugins.patch.jsonc`, api/plugins/composition.ts).
 */
import { AlertTriangle, FileCog, Loader2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { parsePluginPatch } from "../../api/plugins/composition";
import type {
  PluginListResponse,
  PluginPatchesResponse,
} from "../../api/plugins/http-types";
import type { PluginScope, PluginSnapshot } from "../../plugin-sdk";
import type { PluginApi } from "../deck-plugins-api";
import { useReportUnsavedChanges } from "../hooks/use-unsaved-changes";
import {
  Callout,
  linkButton,
  message,
  panel,
  primaryButton,
  secondaryButton,
} from "./deck-plugin-ui";

const warnIcon = (
  <AlertTriangle className="size-4 text-amber-400" aria-hidden="true" />
);

/** The `plugin.info.id` of what runs instead of a plugin, if anything does. */
export function replacementOf(
  plugin: Pick<PluginSnapshot, "state">,
): string | null {
  return plugin.state.kind === "replaced" ? plugin.state.by : null;
}

/** Safe mode and the patch entries that could not be applied. */
export function CompositionNotices({
  composition,
  pageSafeMode,
}: {
  composition: PluginListResponse["composition"];
  pageSafeMode: boolean;
}) {
  const safe = composition?.safeMode || pageSafeMode;
  const problems = composition?.problems ?? [];
  return (
    <>
      {safe && (
        <Callout
          tone="warn"
          role="status"
          icon={warnIcon}
          title="Safe mode: only the built-in plugins run, as shipped"
        >
          {composition?.safeMode
            ? "Codex Deck was started with --safe-mode. Fix or disable the plugin that broke, then start it without the option."
            : "This page was opened with ?safeMode=1; plugin servers still run. Fix or disable the plugin that broke, then remove it from the address."}
        </Callout>
      )}
      {problems.length > 0 && (
        <Callout
          tone="warn"
          role="alert"
          icon={warnIcon}
          title="Some plugin changes were not applied"
        >
          <ul className="list-disc space-y-0.5 pl-4">
            {problems.map((problem) => (
              <li key={`${problem.pluginId}:${problem.message}`}>
                {problem.message}
              </li>
            ))}
          </ul>
        </Callout>
      )}
    </>
  );
}

/** What a plugin stands in for, and what stands in for it. */
export function ReplacementCard({
  plugin,
  plugins,
  busy,
  onReplace,
  onOpen,
}: {
  plugin: PluginSnapshot;
  plugins: readonly PluginSnapshot[];
  busy: boolean;
  onReplace(target: PluginSnapshot, by: PluginSnapshot | null): void;
  onOpen(pluginId: string): void;
}) {
  const find = (id: string) =>
    plugins.find((candidate) => candidate.info.id === id);
  const nameOf = (id: string) => find(id)?.info.name ?? id;
  const by = replacementOf(plugin);
  // What it can stand in for, and what a patch file has it stand in for.
  const targets = plugins.filter(
    (target) =>
      target.replaceable &&
      target.info.id !== plugin.info.id &&
      (plugin.canReplace?.includes(target.info.id) ||
        replacementOf(target) === plugin.info.id),
  );
  const pins = plugin.pins ?? {};
  const fixed = [
    pins.enabled && `Whether it is enabled is set by ${pins.enabled}.`,
    pins.config?.length &&
      `Parts of its configuration are set by ${pins.config.join(" and ")}.`,
  ].filter(Boolean);
  if (!by && !targets.length && !fixed.length) return null;
  return (
    <section
      aria-label="Replacement"
      className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3 text-sm"
    >
      {by && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-zinc-200">
            <button
              type="button"
              className={linkButton + " text-sm"}
              onClick={() => onOpen(by)}
            >
              {nameOf(by)}
            </button>{" "}
            runs instead of it.
            {pins.replaceWith && (
              <span className="block break-all text-xs text-zinc-500">
                Set by {pins.replaceWith}
              </span>
            )}
          </p>
          {!pins.replaceWith && (
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              onClick={() => onReplace(plugin, null)}
            >
              Use {plugin.info.name} again
            </button>
          )}
        </div>
      )}
      {targets.length > 0 && (
        <>
          <h3 className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Can replace
          </h3>
          <ul className="flex flex-col gap-1.5">
            {targets.map((target) => {
              const current = replacementOf(target);
              const mine = current === plugin.info.id;
              const file = target.pins?.replaceWith;
              return (
                <li
                  key={target.info.id}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="min-w-0 break-words text-zinc-200">
                    {target.info.name}
                    <span className="ml-2 break-all text-xs text-zinc-500">
                      {mine
                        ? "Replaced by this plugin"
                        : current
                          ? `Replaced by ${nameOf(current)}`
                          : "In use"}
                      {file ? `, set by ${file}` : ""}
                    </span>
                  </span>
                  {!file && (
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={busy || (!mine && !plugin.enabled)}
                      title={
                        mine || plugin.enabled
                          ? undefined
                          : "Enable this plugin first."
                      }
                      onClick={() => onReplace(target, mine ? null : plugin)}
                    >
                      {mine
                        ? `Use ${target.info.name} again`
                        : `Use instead of ${target.info.name}`}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {fixed.map((text) => (
        <p key={String(text)} className="break-all text-xs text-zinc-500">
          {text}
        </p>
      ))}
    </section>
  );
}

const EXAMPLE = `{
  // Applied over the choices made in the Plugins window.
  "plugins": {
    // "codex-deck.pets": { "enabled": false },
    // "my-plugin": { "config": { "limit": 5 } },
    // "codex-deck.files": { "replaceWith": "my-files" },
  },
  "ui": {
    // "pane.right:codex-deck.files/files": { "title": "Project", "order": 5 },
    // "command:my-plugin/hello": { "hidden": true },
  },
}
`;

type PatchFile = PluginPatchesResponse["files"][number];

function PatchEditor({
  file,
  api,
  onSaved,
}: {
  file: PatchFile;
  api: PluginApi;
  onSaved(files: PatchFile[]): void;
}) {
  const [base, setBase] = useState(file);
  const [text, setText] = useState(file.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const dirty = text !== base.text;
  useReportUnsavedChanges(dirty);
  // A newer file replaces the text unless it is being edited.
  useEffect(() => {
    if (dirty || file.rev === base.rev) return;
    setBase(file);
    setText(file.text);
  }, [file, base, dirty]);
  const everywhere = file.scope === "global";

  const save = async () => {
    setError("");
    try {
      parsePluginPatch(text);
    } catch (reason) {
      setError(message(reason));
      return;
    }
    setSaving(true);
    try {
      const { files } = await api.writePatch({
        scope: file.scope,
        text,
        rev: base.rev,
      });
      const saved = files.find((entry) => entry.scope === file.scope);
      if (saved) {
        setBase(saved);
        setText(saved.text);
      }
      onSaved(files);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm text-zinc-200">
        {everywhere ? "All Codex homes" : "This Codex home"}
        <span className="block break-all font-mono text-[11px] text-zinc-500">
          {file.file}
        </span>
      </label>
      {file.error && (
        <p role="alert" className="break-words text-xs text-amber-300">
          {file.error} Its last working contents stay in effect.
        </p>
      )}
      <textarea
        id={id}
        value={text}
        rows={Math.min(18, Math.max(4, text.split("\n").length + 1))}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        placeholder="Empty: nothing is changed"
        onChange={(event) => setText(event.currentTarget.value)}
        className="block w-full min-w-0 resize-y rounded-md border border-zinc-700 bg-zinc-950 p-2 font-mono text-base leading-5 text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-cyan-500 sm:text-xs"
      />
      {error && (
        <p role="alert" className="break-words text-xs text-rose-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryButton}
          disabled={!dirty || saving}
          onClick={() => void save()}
        >
          {saving && (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          )}
          Save and apply
        </button>
        {dirty && (
          <button
            type="button"
            className={secondaryButton}
            disabled={saving}
            onClick={() => {
              setError("");
              setBase(file);
              setText(file.text);
            }}
          >
            Discard changes
          </button>
        )}
        {!text.trim() && (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => setText(EXAMPLE)}
          >
            Start from an example
          </button>
        )}
      </div>
    </div>
  );
}

/** Opens the patch files for editing. */
export function PatchFilesCard({
  api,
  onApplied,
}: {
  api: PluginApi;
  onApplied(): void;
}) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<PatchFile[] | null>(null);
  const [error, setError] = useState("");
  const contents = useId();
  const load = useCallback(() => {
    setError("");
    void api.readPatches().then(
      (response) => setFiles(response.files),
      (reason) => setError(message(reason)),
    );
  }, [api]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);
  const order: PluginScope[] = ["home", "global"];
  return (
    <div className={`${panel} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 basis-56 text-xs text-zinc-400">
          Patch files change built-in and installed plugins without touching
          their code: turn off, configure or replace a plugin, or hide, rename
          and reorder what it adds. They survive updates.
        </p>
        <div className="flex flex-wrap gap-2">
          {open && (
            <button type="button" className={secondaryButton} onClick={load}>
              Reload
            </button>
          )}
          <button
            type="button"
            className={secondaryButton}
            aria-expanded={open}
            aria-controls={contents}
            onClick={() => setOpen((shown) => !shown)}
          >
            <FileCog className="size-4" aria-hidden="true" />
            {open ? "Hide patch files" : "Edit patch files"}
          </button>
        </div>
      </div>
      {/* Kept mounted, so hiding it keeps an edit. */}
      <div id={contents} hidden={!open} className="space-y-4">
        {error && (
          <p role="alert" className="break-words text-xs text-rose-300">
            {error}
          </p>
        )}
        {!files && !error && (
          <p role="status" className="text-xs text-zinc-400">
            Loading…
          </p>
        )}
        {order.map((scope) => {
          const file = files?.find((entry) => entry.scope === scope);
          return (
            file && (
              <PatchEditor
                key={file.file}
                file={file}
                api={api}
                onSaved={(saved) => {
                  setFiles(saved);
                  onApplied();
                }}
              />
            )
          );
        })}
        {files && (
          <p className="text-xs text-zinc-500">
            This home’s file wins over the one for all homes. Edits made on disk
            apply too.
          </p>
        )}
      </div>
    </div>
  );
}
