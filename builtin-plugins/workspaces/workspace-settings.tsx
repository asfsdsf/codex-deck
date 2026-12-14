import { useContext, useEffect, useReducer, useState } from "react";
import { LayoutDashboard, Trash2 } from "lucide-react";
import { usePluginCtx } from "../../web/plugin-host/react";
import {
  WorkspaceContext,
  describeWorkspace,
  readPresets,
  type WorkspacePreset,
} from "./workspaces";

function usePresets() {
  const workspace = useContext(WorkspaceContext);
  const plugin = usePluginCtx();
  const key = "layouts.v1." + workspace?.scope;
  const [, refresh] = useReducer((n) => n + 1, 0);
  useEffect(
    () =>
      plugin?.state.subscribe((changed) => {
        if (!changed || key === changed) refresh();
      }),
    [key, plugin],
  );
  if (!workspace || !plugin) return null;
  return {
    ...workspace,
    presets: readPresets(plugin.state.get(key)),
    save(next: WorkspacePreset[]) {
      plugin.state.set(key, next);
      return JSON.stringify(plugin.state.get(key)) === JSON.stringify(next);
    },
  };
}

export function WorkspaceSwitcher() {
  const store = usePresets();
  if (!store?.presets.length) return null;
  return (
    <label className="mx-2 flex shrink-0 items-center gap-2 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800/60">
      <LayoutDashboard className="h-4 w-4 shrink-0" />
      <select
        aria-label="Switch workspace"
        value=""
        className="h-7 min-w-0 flex-1 cursor-pointer bg-transparent"
        onChange={(event) => {
          const preset = store.presets.find(
            (p) => p.name === event.target.value,
          );
          if (preset) store.apply(preset);
        }}
      >
        <option value="" disabled>
          Switch workspace
        </option>
        {store.presets.map((p) => (
          <option key={p.name} value={p.name}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const button =
  "rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50";

export function WorkspaceSettings() {
  const store = usePresets();
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  if (!store) return null;
  const current = store.capture();
  const duplicate = store.presets.some((row) => row.name === name.trim());
  function save(next: WorkspacePreset[], confirmation: string) {
    if (!store?.save(next))
      return setNotice("Could not save workspaces. Check browser storage.");
    setNotice(confirmation);
    setName("");
  }
  return (
    <div className="space-y-5 text-sm">
      <form
        className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || duplicate) return;
          save(
            [...store.presets, { ...current, name: name.trim() }],
            "Workspace saved. Switch layouts from the sidebar.",
          );
        }}
      >
        <div className="font-medium">Current layout</div>
        <p className="break-words text-xs text-zinc-400">
          {describeWorkspace(current)}
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Workspace name"
            maxLength={64}
            placeholder="Workspace name"
            className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNotice("");
            }}
          />
          <button
            disabled={!name.trim() || duplicate}
            className="rounded-lg bg-[var(--deck-accent)] px-3 py-2 text-xs font-medium text-[var(--deck-accent-fg)] disabled:opacity-50"
          >
            Save workspace
          </button>
        </div>
        {duplicate && (
          <p className="text-xs text-amber-400">
            This name is in use. Choose Update to replace its layout.
          </p>
        )}
      </form>
      {notice && (
        <p role="status" className="text-xs text-zinc-400">
          {notice}
        </p>
      )}
      <div className="divide-y divide-zinc-800">
        {store.presets.map((row) => (
          <div
            key={row.name}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 flex-1 basis-44">
              <p className="break-words font-medium">{row.name}</p>
              <p
                className="mt-1 break-words text-xs text-zinc-400"
                title={row.project ?? undefined}
              >
                {describeWorkspace(row)}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button className={button} onClick={() => store.apply(row)}>
                Apply
              </button>
              <button
                className={button}
                title="Replace with the current layout"
                onClick={() =>
                  save(
                    store.presets.map((p) =>
                      p === row ? { ...current, name: row.name } : p,
                    ),
                    "Workspace updated.",
                  )
                }
              >
                Update
              </button>
              <button
                className="rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                aria-label={"Delete workspace " + row.name}
                onClick={() =>
                  save(
                    store.presets.filter((p) => p !== row),
                    "Workspace deleted.",
                  )
                }
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
