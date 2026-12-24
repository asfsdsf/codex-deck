/**
 * Import a plugin from a Git repository or a folder on the Codex Deck
 * machine: the server fetches the package, then it is imported like a folder
 * chosen in the browser. Remembering the source lets relative dependency
 * paths in its plugin.json be followed.
 */
import { FolderOpen, GitBranch, Loader2, Package } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { PluginPackageSource } from "../../api/plugins/types";
import {
  fieldInput,
  panel,
  primaryButton,
  secondaryButton,
} from "./deck-plugin-ui";

type Kind = PluginPackageSource["kind"];

const KINDS: Array<{ kind: Kind; label: string; icon: typeof GitBranch }> = [
  { kind: "npm", label: "npm package", icon: Package },
  { kind: "git", label: "Git repository", icon: GitBranch },
  { kind: "path", label: "Folder path", icon: FolderOpen },
];

export function PluginSourceForm({
  busy,
  onFetch,
  onCancel,
}: {
  busy: boolean;
  onFetch(source: PluginPackageSource): void;
  onCancel(): void;
}) {
  const [kind, setKind] = useState<Kind>("npm");
  const [spec, setSpec] = useState("");
  const [registry, setRegistry] = useState("");
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("");
  const [directory, setDirectory] = useState("");
  const [path, setPath] = useState("");

  const ready =
    kind === "npm"
      ? spec.trim() !== ""
      : kind === "git"
        ? url.trim() !== ""
        : path.trim() !== "";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    onFetch(
      kind === "npm"
        ? {
            kind: "npm",
            spec: spec.trim(),
            ...(registry.trim() ? { registry: registry.trim() } : {}),
            ...(directory.trim() ? { directory: directory.trim() } : {}),
          }
        : kind === "git"
          ? {
              kind: "git",
              url: url.trim(),
              ...(ref.trim() ? { ref: ref.trim() } : {}),
              ...(directory.trim() ? { directory: directory.trim() } : {}),
            }
          : { kind: "path", path: path.trim() },
    );
  };

  return (
    <form
      onSubmit={submit}
      aria-label="Import a plugin from npm, Git or a path"
      className={`${panel} space-y-3`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-zinc-200">
          Import from npm, Git or a path
        </h4>
        <div
          role="radiogroup"
          aria-label="Source"
          className="inline-flex rounded-md border border-zinc-700 p-0.5"
        >
          {KINDS.map(({ kind: value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              onClick={() => setKind(value)}
              className={`inline-flex min-h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors ${
                kind === value
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>
      {kind === "npm" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 sm:col-span-2">
            <span className="text-xs text-zinc-400">
              npm package or .tgz path
            </span>
            <input
              className={fieldInput}
              value={spec}
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              placeholder="@scope/my-plugin@^1.0.0 or my-codex-plugin"
              onChange={(event) => setSpec(event.currentTarget.value)}
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-zinc-400">
              Registry URL <span className="text-zinc-500">(optional)</span>
            </span>
            <input
              className={fieldInput}
              value={registry}
              spellCheck={false}
              autoCapitalize="off"
              placeholder="Default npm registry"
              onChange={(event) => setRegistry(event.currentTarget.value)}
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-zinc-400">
              Folder in the package{" "}
              <span className="text-zinc-500">(optional)</span>
            </span>
            <input
              className={fieldInput}
              value={directory}
              spellCheck={false}
              autoCapitalize="off"
              placeholder="Package root"
              onChange={(event) => setDirectory(event.currentTarget.value)}
            />
          </label>
        </div>
      ) : kind === "git" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 sm:col-span-2">
            <span className="text-xs text-zinc-400">Repository URL</span>
            <input
              className={fieldInput}
              value={url}
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              placeholder="https://github.com/you/my-plugin.git"
              onChange={(event) => setUrl(event.currentTarget.value)}
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-zinc-400">
              Branch, tag or commit{" "}
              <span className="text-zinc-500">(optional)</span>
            </span>
            <input
              className={fieldInput}
              value={ref}
              spellCheck={false}
              autoCapitalize="off"
              placeholder="Default branch"
              onChange={(event) => setRef(event.currentTarget.value)}
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-zinc-400">
              Folder in the repository{" "}
              <span className="text-zinc-500">(optional)</span>
            </span>
            <input
              className={fieldInput}
              value={directory}
              spellCheck={false}
              autoCapitalize="off"
              placeholder="Repository root"
              onChange={(event) => setDirectory(event.currentTarget.value)}
            />
          </label>
        </div>
      ) : (
        <label className="block space-y-1">
          <span className="text-xs text-zinc-400">
            Plugin folder on the Codex Deck machine
          </span>
          <input
            className={fieldInput}
            value={path}
            autoFocus
            spellCheck={false}
            autoCapitalize="off"
            placeholder="/path/to/my-plugin or ~/plugins/my-plugin"
            onChange={(event) => setPath(event.currentTarget.value)}
          />
        </label>
      )}
      <p className="text-xs text-zinc-400">
        {kind === "npm"
          ? "Codex Deck fetches the package tarball with npm on the machine it runs on (lifecycle scripts disabled). The package must contain plugin.json."
          : kind === "git"
            ? "Codex Deck fetches the repository with git on the machine it runs on; private repositories need credentials that work there without a prompt."
            : "The folder must contain plugin.json. Its files are read once; later edits are not picked up."}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className={primaryButton}
          disabled={!ready || busy}
        >
          {busy && (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          )}
          {busy ? "Fetching…" : "Fetch plugin"}
        </button>
        <button
          type="button"
          className={secondaryButton}
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
