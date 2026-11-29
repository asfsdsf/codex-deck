import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { DeckContext } from "../../plugin-sdk";
import type { SelectionStore } from "./store";
import { ChangeCounts } from "./turn-changes-card";
import type { TurnChangesDiff, TurnChangesSummary } from "./types";
import "./turn-changes.css";

const DiffFiles = lazy(() => import("../git/diff-view"));

type Call = <T>(method: string, params: unknown) => Promise<T>;

type Loaded<T> =
  | { status: "loading"; key: string }
  | { status: "ready"; key: string; value: T }
  | { status: "error"; key: string; message: string };

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads `load()` whenever `key` or `reload` changes; null `key` loads
 * nothing. A reload keeps showing the value it replaces.
 */
function useLoaded<T>(
  key: string | null,
  load: () => Promise<T>,
  reload = 0,
): Loaded<T> | null {
  const [state, setState] = useState<Loaded<T> | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    setState((current) =>
      current?.key === key ? current : { status: "loading", key },
    );
    loadRef.current().then(
      (value) => {
        if (!cancelled) setState({ status: "ready", key, value });
      },
      (error: unknown) => {
        if (!cancelled)
          setState({ status: "error", key, message: messageOf(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, reload]);
  return key !== null && state?.key === key ? state : null;
}

function turnLabel(turn: TurnChangesSummary, index: number): string {
  const count = `${turn.files.length} ${turn.files.length === 1 ? "file" : "files"}`;
  return `${index + 1}. ${turn.prompt ?? "Turn"} · ${count}`;
}

/**
 * The right pane: the diff of one turn's changes, with the file the user
 * clicked in the conversation scrolled into view. Without a click it shows
 * the latest turn that changed files; the picker switches turns.
 */
export default function TurnChangesPane({
  context,
  active,
  call,
  selection: selectionStore,
}: {
  context: DeckContext | null;
  active: boolean;
  call: Call;
  selection: SelectionStore;
}) {
  const threadId = context?.threadId ?? null;
  const clicked = useSyncExternalStore(
    selectionStore.subscribe,
    selectionStore.get,
  );
  const selection = clicked?.threadId === threadId ? clicked : null;
  const nonce = selection?.nonce ?? 0;
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [threadId, nonce]);

  const turns = useLoaded(
    threadId && active ? threadId : null,
    () =>
      call<{ turns: TurnChangesSummary[] }>("turns", { threadId }).then(
        (result) => result.turns,
      ),
    nonce,
  );
  const turnList = turns?.status === "ready" ? turns.value : null;
  const turnId =
    picked ?? selection?.turnId ?? turnList?.at(-1)?.turnId ?? null;
  const diff = useLoaded(
    threadId && turnId && active ? `${threadId}\n${turnId}` : null,
    () => call<TurnChangesDiff | null>("diff", { threadId, turnId }),
  );
  const diffValue = diff?.status === "ready" ? diff.value : null;
  const combined = useMemo(
    () => diffValue?.files.map((file) => file.diff).join("\n") ?? "",
    [diffValue],
  );
  const totals = useMemo(
    () =>
      diffValue?.files.reduce(
        (sum, file) => ({
          additions: sum.additions + file.additions,
          deletions: sum.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ) ?? null,
    [diffValue],
  );

  const bodyRef = useRef<HTMLDivElement>(null);
  const focusPath =
    picked === null && selection?.turnId === turnId ? selection?.path : null;
  const [diffMounted, setDiffMounted] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !focusPath || !diffValue) return;
    const target = [
      ...body.querySelectorAll<HTMLElement>("[data-diff-file]"),
    ].find((element) => element.dataset.diffFile === focusPath);
    if (!target) return;
    target.scrollIntoView({ block: "start" });
    target.classList.remove("turn-changes-pane__flash");
    void target.offsetWidth;
    target.classList.add("turn-changes-pane__flash");
  }, [focusPath, diffValue, nonce, diffMounted]);

  if (!threadId)
    return (
      <div className="right-pane-git">
        <div className="right-pane-git__notice" data-page="true">
          Select a session to see the files its turns changed.
        </div>
      </div>
    );

  const options = turnList ? [...turnList] : [];
  if (turnId && !options.some((turn) => turn.turnId === turnId))
    options.push({
      turnId,
      prompt: "Selected turn",
      changedAt: null,
      ended: true,
      files: diffValue?.files ?? [],
      additions: totals?.additions ?? 0,
      deletions: totals?.deletions ?? 0,
    });

  let body;
  if (turns?.status === "error")
    body = (
      <div
        className="right-pane-git__notice"
        data-kind="error"
        data-page="true"
      >
        {turns.message}
      </div>
    );
  else if (turnList && turnList.length === 0 && !turnId)
    body = (
      <div className="right-pane-git__notice" data-page="true">
        No turn of this session has changed files yet.
      </div>
    );
  else if (diff?.status === "error")
    body = (
      <div
        className="right-pane-git__notice"
        data-kind="error"
        data-page="true"
      >
        {diff.message}
      </div>
    );
  else if (diff?.status === "ready" && !diffValue)
    body = (
      <div className="right-pane-git__notice" data-page="true">
        This turn changed no files.
      </div>
    );
  else if (diffValue)
    body = (
      <>
        {diffValue.approximateLines ? (
          <div className="right-pane-git__notice">
            This turn was recorded by an older Codex without line numbers.
          </div>
        ) : null}
        {diffValue.files.some((file) => file.truncated) ? (
          <div className="right-pane-git__notice" data-kind="warn">
            Some changes are too large to show in full.
          </div>
        ) : null}
        <Suspense fallback={null}>
          <DiffMountProbe onMount={() => setDiffMounted((n) => n + 1)} />
          <DiffFiles
            key={`${threadId}\n${diffValue.turnId}`}
            diff={combined}
            hideLineNumbers={diffValue.approximateLines}
          />
        </Suspense>
      </>
    );
  else
    body = (
      <div className="right-pane-git__notice" data-page="true">
        Loading changes…
      </div>
    );

  return (
    <div className="right-pane-git" data-turn-changes-pane>
      <div className="right-pane-git__diff-head">
        <select
          className="turn-changes-pane__picker"
          aria-label="Turn"
          value={turnId ?? ""}
          disabled={options.length === 0}
          onChange={(event) => setPicked(event.target.value || null)}
        >
          {options.length === 0 ? <option value="">No changes</option> : null}
          {options
            .map((turn, index) => (
              <option key={turn.turnId} value={turn.turnId}>
                {turnLabel(turn, index)}
              </option>
            ))
            .reverse()}
        </select>
        {totals ? (
          <ChangeCounts
            additions={totals.additions}
            deletions={totals.deletions}
          />
        ) : null}
      </div>
      <div
        ref={bodyRef}
        className="right-pane-git__pane-body"
        data-loading={
          diff?.status === "loading" || turns?.status === "loading" || undefined
        }
      >
        {body}
      </div>
    </div>
  );
}

/** Tells the pane when the lazily loaded diff view has rendered. */
function DiffMountProbe({ onMount }: { onMount(): void }) {
  const ref = useRef(onMount);
  ref.current = onMount;
  useEffect(() => {
    ref.current();
  }, []);
  return null;
}
