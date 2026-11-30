import type { SpriteCubbySource } from "./types";
import { Field, fieldClass } from "./ui-parts";

/** Choose where SpriteCubby's code comes from: a folder, or a Git repository. */
export function SourceFields({
  value,
  onChange,
}: {
  value: SpriteCubbySource | null;
  onChange: (source: SpriteCubbySource) => void;
}) {
  const kind = value?.kind ?? "path";
  const choose = (next: "path" | "git") => {
    if (next === kind && value) return;
    onChange(
      next === "path"
        ? { kind: "path", path: value?.kind === "path" ? value.path : "" }
        : {
            kind: "git",
            url: value?.kind === "git" ? value.url : "",
            ref: value?.kind === "git" ? value.ref : "",
          },
    );
  };
  const tabClass = (active: boolean) =>
    `min-h-8 flex-1 rounded-md px-3 text-xs font-medium transition-colors ${active ? "bg-zinc-700/80 text-zinc-50" : "text-zinc-400 hover:text-zinc-100"}`;
  return (
    <div className="space-y-3">
      <div
        role="radiogroup"
        aria-label="Where SpriteCubby's code is"
        className="flex gap-0.5 rounded-lg bg-zinc-800/50 p-[3px]"
      >
        <button
          type="button"
          role="radio"
          aria-checked={kind === "path"}
          className={tabClass(kind === "path")}
          onClick={() => choose("path")}
        >
          Folder on this machine
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={kind === "git"}
          className={tabClass(kind === "git")}
          onClick={() => choose("git")}
        >
          Git repository
        </button>
      </div>
      {kind === "path" ? (
        <Field
          label="SpriteCubby folder"
          hint="An existing checkout. Codex Deck runs it as it is and never changes its files; an unbuilt checkout is built only when you choose Build."
        >
          <input
            className={fieldClass}
            value={value?.kind === "path" ? value.path : ""}
            onChange={(event) =>
              onChange({ kind: "path", path: event.target.value })
            }
            placeholder="/Users/you/code/spritecubby"
            spellCheck={false}
            autoCapitalize="off"
          />
        </Field>
      ) : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
          <Field
            label="Repository URL"
            hint="Cloned into Codex Deck's own folder and built there."
          >
            <input
              className={fieldClass}
              value={value?.kind === "git" ? value.url : ""}
              onChange={(event) =>
                onChange({
                  kind: "git",
                  url: event.target.value,
                  ref: value?.kind === "git" ? value.ref : "",
                })
              }
              placeholder="https://github.com/owner/spritecubby.git"
              spellCheck={false}
              autoCapitalize="off"
            />
          </Field>
          <Field
            label="Branch, tag or commit"
            hint="Empty: the default branch."
          >
            <input
              className={fieldClass}
              value={value?.kind === "git" ? value.ref : ""}
              onChange={(event) =>
                onChange({
                  kind: "git",
                  url: value?.kind === "git" ? value.url : "",
                  ref: event.target.value,
                })
              }
              placeholder="main"
              spellCheck={false}
              autoCapitalize="off"
            />
          </Field>
        </div>
      )}
    </div>
  );
}
