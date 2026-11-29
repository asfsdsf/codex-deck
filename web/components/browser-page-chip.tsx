import { Globe, Plus, X } from "lucide-react";
import { useState } from "react";

/**
 * The browser page a side panel message is about: a chip in the composer
 * (which the user can leave out) and a tag on sent messages, in place of the
 * `<browser_context>` block the message carries for Codex.
 */

/** A site's icon, always small (sites serve icons of any size), or a globe. */
function PageIcon({ url, favIconUrl }: { url: string; favIconUrl?: string }) {
  const [failed, setFailed] = useState(false);
  if (favIconUrl && !failed && /^(https?|data):/.test(favIconUrl))
    return (
      <img
        src={favIconUrl}
        alt=""
        width={14}
        height={14}
        className="h-3.5 w-3.5 flex-none rounded-[3px] object-contain"
        onError={() => setFailed(true)}
      />
    );
  return (
    <Globe
      aria-hidden
      className="h-3.5 w-3.5 flex-none text-zinc-500"
      data-url={url}
    />
  );
}

export function BrowserPageChip({
  page,
  attached,
  onToggle,
}: {
  page: { title: string; url: string; favIconUrl?: string };
  attached: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex px-3 pt-2">
      <span
        className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-zinc-700/70 bg-zinc-900 py-0.5 pr-0.5 pl-1.5 text-xs text-zinc-300 ${
          attached ? "" : "line-through opacity-60"
        }`}
        title={page.url}
        data-testid="browser-page-chip"
      >
        <PageIcon url={page.url} favIconUrl={page.favIconUrl} />
        <span className="min-w-0 truncate">{page.title || page.url}</span>
        <button
          type="button"
          onClick={onToggle}
          aria-label={attached ? "Don't use this page" : "Use this page"}
          title={attached ? "Don't use this page" : "Use this page"}
          className="grid h-5 w-5 flex-none place-items-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {attached ? <X size={12} /> : <Plus size={12} />}
        </button>
      </span>
    </div>
  );
}

/** The page a sent message was about, shown above its text. */
export function BrowserPageTag({
  page,
}: {
  page: { title: string; url: string };
}) {
  return (
    <a
      href={page.url}
      target="_blank"
      rel="noreferrer"
      title={page.url}
      className="mb-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md border border-zinc-700/70 bg-zinc-900/60 px-1.5 py-0.5 text-xs text-zinc-400 no-underline hover:text-zinc-200"
    >
      <Globe aria-hidden className="h-3.5 w-3.5 flex-none" />
      <span className="min-w-0 truncate">{page.title || page.url}</span>
    </a>
  );
}
