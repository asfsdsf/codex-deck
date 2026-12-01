import { useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  Hammer,
  Info,
  Loader2,
  RefreshCw,
  TriangleAlert,
  X,
  XCircle,
} from "lucide-react";
import type { SpriteCubbyStore } from "./store";
import {
  checkMatchesSource,
  sameCommit,
  type OfficeStatus,
  type OfficeUpdate,
  type SourceUpdateCheck,
  type SpriteCubbySource,
} from "./types";
import { Button, LogBlock, errorText } from "./ui-parts";

/**
 * Settings → SpriteCubby → Updates: compare the code the office runs with
 * what an update would run, and update or build. A Git source is fetched and
 * built in Codex Deck's clone; a folder is built as it is on disk (Codex Deck
 * never pulls into it). A running office keeps running until the new build is
 * ready, and every page sees the same check and progress.
 */

function ago(value: string | number | null): string {
  if (value === null || value === "") return "";
  const time = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(time).toLocaleDateString();
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

function VersionCell({
  label,
  version,
  commit,
  detail,
}: {
  label: string;
  version: string | null;
  commit: string | null;
  detail?: string | null;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 font-mono text-xs text-zinc-200">
        {version || commit ? (
          <>
            {version ? <span>{version}</span> : null}
            {version && commit ? (
              <span className="text-zinc-600">·</span>
            ) : null}
            {commit ? <span>{commit.slice(0, 10)}</span> : null}
          </>
        ) : (
          <span className="font-sans text-zinc-500">—</span>
        )}
      </div>
      {detail ? (
        <div
          className="mt-0.5 truncate text-[11px] text-zinc-500"
          title={detail}
        >
          {detail}
        </div>
      ) : null}
    </div>
  );
}

interface Verdict {
  tone: "available" | "current" | "neutral";
  text: string;
}

/** What the check says, in words; null when there is no check to read. */
function verdictFor(
  check: SourceUpdateCheck,
  source: SpriteCubbySource,
): Verdict {
  const where =
    source.kind === "git"
      ? `on ${source.ref ? `“${source.ref}”` : "the default branch"}`
      : "in the folder";
  if (check.updateAvailable === null)
    return {
      tone: "neutral",
      text:
        check.note ??
        "There is nothing to compare yet. Start the office, then check again.",
    };
  if (!check.updateAvailable)
    return {
      tone: "current",
      text: check.pinned
        ? "Up to date. The source is pinned to a commit, so Update keeps it; set a branch or tag to follow newer code."
        : source.kind === "git"
          ? "Up to date: the office runs the latest commit."
          : "Up to date: the office runs the folder's commit.",
    };
  if (check.behind && !check.ahead)
    return {
      tone: "available",
      text: `${plural(check.behind, "newer commit")} ${where}.`,
    };
  if (check.ahead && !check.behind)
    return {
      tone: "available",
      text:
        source.kind === "git"
          ? `The branch moved back: ${plural(check.ahead, "commit")} the office runs ${check.ahead === 1 ? "is" : "are"} no longer on it.`
          : `The folder is at an older commit: ${plural(check.ahead, "commit")} the office runs ${check.ahead === 1 ? "is" : "are"} not in it.`,
    };
  if (check.behind && check.ahead)
    return {
      tone: "available",
      text: `Different code ${where}: ${plural(check.behind, "commit")} the office does not have, and ${check.ahead} it has that ${source.kind === "git" ? "the branch" : "the folder"} does not.`,
    };
  return { tone: "available", text: `A different commit is ${where}.` };
}

function VerdictLine({ verdict }: { verdict: Verdict }) {
  const Icon =
    verdict.tone === "available"
      ? ArrowUpCircle
      : verdict.tone === "current"
        ? CheckCircle2
        : Info;
  const color =
    verdict.tone === "available"
      ? "text-cyan-300"
      : verdict.tone === "current"
        ? "text-emerald-300"
        : "text-zinc-400";
  return (
    <p className={`flex items-start gap-2 text-xs leading-5 ${color}`}>
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">{verdict.text}</span>
    </p>
  );
}

function CommitList({ check }: { check: SourceUpdateCheck }) {
  if (check.commits.length === 0) return null;
  const more = (check.behind ?? 0) - check.commits.length;
  return (
    <div className="min-w-0">
      <ul className="max-h-48 min-w-0 divide-y divide-zinc-800/70 overflow-auto rounded-lg border border-zinc-800 bg-zinc-900/50">
        {check.commits.map((commit) => (
          <li
            key={commit.hash}
            className="flex min-w-0 items-baseline gap-2 px-2.5 py-1.5 text-xs"
          >
            <span className="shrink-0 font-mono text-[11px] text-zinc-500">
              {commit.hash.slice(0, 7)}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-zinc-300"
              title={commit.subject}
            >
              {commit.subject}
            </span>
            <span className="hidden shrink-0 text-[11px] text-zinc-500 sm:inline">
              {ago(commit.date)}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1 text-[11px] text-zinc-500">
          and {plural(more, "earlier commit")}.
        </p>
      ) : null}
    </div>
  );
}

const UPDATE_TONE: Record<
  Exclude<OfficeUpdate["state"], "running">,
  { icon: typeof CheckCircle2; className: string; label: string }
> = {
  done: {
    icon: CheckCircle2,
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    label: "Last update",
  },
  failed: {
    icon: XCircle,
    className: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    label: "Update failed",
  },
  canceled: {
    icon: X,
    className: "border-zinc-700 bg-zinc-900/60 text-zinc-400",
    label: "Update canceled",
  },
};

function UpdateProgress({
  update,
  status,
  onCancel,
  canceling,
}: {
  update: OfficeUpdate;
  status: OfficeStatus;
  onCancel: () => void;
  canceling: boolean;
}) {
  if (update.state === "running")
    return (
      <div
        className="min-w-0 space-y-2 rounded-xl border border-cyan-600/40 bg-cyan-500/5 p-3"
        aria-live="polite"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 text-xs text-zinc-200">
            <Loader2
              className="size-3.5 shrink-0 animate-spin text-cyan-300"
              aria-hidden
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {update.message}
            </span>
          </p>
          <Button
            icon={X}
            variant="danger"
            busy={canceling}
            onClick={onCancel}
            title={
              update.live
                ? "Stop the build; the office keeps running the code it has"
                : "Stop the build"
            }
          >
            Cancel
          </Button>
        </div>
        {update.live ? (
          <p className="text-[11px] leading-4 text-zinc-500">
            The office keeps running {update.from ?? "its current code"} and
            restarts once the new build is ready.
          </p>
        ) : null}
        <LogBlock lines={status.log.slice(-12)} />
      </div>
    );
  const tone = UPDATE_TONE[update.state];
  const Icon = tone.icon;
  return (
    <div
      className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5 ${tone.className}`}
      role={update.state === "failed" ? "alert" : undefined}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
        <span className="font-medium">{tone.label}</span>
        {update.finishedAt ? (
          <span className="opacity-75"> · {ago(update.finishedAt)}</span>
        ) : null}
        <br />
        {update.message}
      </span>
    </div>
  );
}

export function UpdatesSection({
  store,
  source,
  sourceDirty,
  status,
  updateCheck,
}: {
  store: SpriteCubbyStore;
  /** The saved source (what the runner uses). */
  source: SpriteCubbySource | null;
  /** The page has an unsaved change to the source. */
  sourceDirty: boolean;
  status: OfficeStatus;
  updateCheck: SourceUpdateCheck | null;
}) {
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = status.phase === "running" && status.managed;
  const runningCommit = running ? status.commit : null;
  const update = status.update;
  const updating = update?.state === "running";
  const sourceKey = source ? JSON.stringify(source) : "";

  const check = checkMatchesSource(updateCheck, source) ? updateCheck : null;
  // The office changed since the check (an update, a restart, a stop).
  const stale = Boolean(
    check &&
    (running
      ? check.currentKind !== "running" ||
        !sameCommit(check.current, runningCommit)
      : check.currentKind === "running"),
  );

  const runCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      await store.checkUpdates();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setChecking(false);
    }
  };

  // A folder is only read, so it is checked whenever the page opens and
  // whenever the office starts on other code. A repository needs the
  // network: it is checked when asked.
  const autoChecked = useRef<string | null>(null);
  useEffect(() => {
    if (source?.kind !== "path" || sourceDirty || updating) return;
    const key = `${sourceKey}|${runningCommit ?? ""}`;
    if (autoChecked.current === key) return;
    autoChecked.current = key;
    void runCheck();
  }, [source?.kind, sourceKey, sourceDirty, updating, runningCommit]);

  if (!source)
    return (
      <p className="text-xs text-zinc-500">
        Choose where SpriteCubby's code is first.
      </p>
    );

  const control = async (action: "update" | "rebuild" | "cancel") => {
    setBusy(action);
    setError(null);
    try {
      await store.control(action);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const isGit = source.kind === "git";
  const verdict: Verdict | null = check
    ? stale
      ? check.latest.commit && sameCommit(check.latest.commit, runningCommit)
        ? {
            tone: "current",
            text: "Up to date as of the last check: the office runs its latest commit.",
          }
        : {
            tone: "neutral",
            text: "The office changed since the last check. Check again to compare.",
          }
      : verdictFor(check, source)
    : null;
  const currentLabel = running
    ? "Running"
    : check?.currentKind === "checkout" && !stale
      ? "Checked out"
      : "Office";
  const currentCommit = running
    ? status.commit
    : check?.currentKind === "checkout" && !stale
      ? check.current
      : null;
  const latestLabel = isGit
    ? `Latest on ${source.ref || "the default branch"}`
    : "In the folder";
  const primaryLabel = isGit
    ? running
      ? "Update and restart"
      : "Update and start"
    : running
      ? "Build and restart"
      : "Build and start";
  const blocked = sourceDirty || updating;

  return (
    <div className="min-w-0 space-y-3">
      <div className="min-w-0 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <VersionCell
            label={currentLabel}
            version={running ? status.officeVersion : null}
            commit={currentCommit}
            detail={running ? null : "Not running."}
          />
          <VersionCell
            label={latestLabel}
            version={check?.latest.version ?? null}
            commit={check?.latest.commit ?? null}
            detail={
              check
                ? [check.latest.subject, ago(check.latest.date)]
                    .filter(Boolean)
                    .join(" · ") || null
                : "Not checked yet."
            }
          />
        </div>

        {verdict ? <VerdictLine verdict={verdict} /> : null}
        {check && !stale ? <CommitList check={check} /> : null}
        {check && !stale && check.dirty ? (
          <p className="flex items-start gap-2 text-xs leading-5 text-amber-300">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">
              The folder has uncommitted changes; a build includes them.
            </span>
          </p>
        ) : null}
        {sourceDirty ? (
          <p className="text-xs leading-5 text-zinc-500">
            Save the new code location to check it for updates.
          </p>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {check ? (
            <span className="mr-auto text-[11px] text-zinc-500">
              Checked {ago(check.checkedAt)}
            </span>
          ) : null}
          <Button
            icon={RefreshCw}
            busy={checking}
            disabled={blocked}
            onClick={() => void runCheck()}
          >
            {checking ? "Checking" : "Check for updates"}
          </Button>
          {isGit ? (
            <Button
              icon={Hammer}
              busy={busy === "rebuild"}
              disabled={blocked}
              onClick={() => void control("rebuild")}
              title="Run npm ci and npm run build on the commit the office has, then restart"
            >
              Rebuild
            </Button>
          ) : null}
          <Button
            icon={isGit ? Download : Hammer}
            variant="primary"
            busy={busy === (isGit ? "update" : "rebuild")}
            disabled={blocked}
            onClick={() => void control(isGit ? "update" : "rebuild")}
            title={
              isGit
                ? "Fetch the branch, build it beside the running office, then restart on it"
                : "Run npm install and npm run build in the folder, then restart on the new build"
            }
          >
            {primaryLabel}
          </Button>
        </div>
        {error ? (
          <p
            role="alert"
            className="whitespace-pre-line text-xs leading-5 text-rose-300 [overflow-wrap:anywhere]"
          >
            {error}
          </p>
        ) : null}
      </div>

      {update ? (
        <UpdateProgress
          update={update}
          status={status}
          canceling={busy === "cancel"}
          onCancel={() => void control("cancel")}
        />
      ) : null}
    </div>
  );
}
