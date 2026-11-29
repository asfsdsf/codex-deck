import { useEffect, useState, useSyncExternalStore } from "react";
import { FileDiff } from "lucide-react";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import type { TurnChangesStore } from "./store";
import type { TurnFileSummary } from "./types";
import "./turn-changes.css";

/** Longer lists show this many files and a "Show more" button. */
const COLLAPSED_FILES = 6;

export function ChangeCounts(props: { additions: number; deletions: number }) {
  return (
    <span className="turn-changes-counts">
      <span className="turn-changes-counts__add">+{props.additions}</span>
      <span className="turn-changes-counts__del">−{props.deletions}</span>
    </span>
  );
}

function kindTag(file: TurnFileSummary): string | null {
  if (file.kind === "add") return "New";
  if (file.kind === "delete") return "Deleted";
  if (file.oldDisplayPath) return "Renamed";
  return null;
}

function FileRow({
  file,
  onOpen,
}: {
  file: TurnFileSummary;
  onOpen(path: string): void;
}) {
  const slash = file.displayPath.lastIndexOf("/");
  const name = file.displayPath.slice(slash + 1);
  const dir = slash > 0 ? file.displayPath.slice(0, slash) : "";
  const tag = kindTag(file);
  return (
    <li>
      <button
        type="button"
        className="turn-changes-card__file"
        title={
          file.oldDisplayPath
            ? `${file.oldDisplayPath} → ${file.displayPath}`
            : file.displayPath
        }
        aria-label={`Show changes in ${file.displayPath}`}
        onClick={() => onOpen(file.displayPath)}
      >
        <span className="turn-changes-card__file-icon" aria-hidden="true">
          <FileTypeIcon path={file.displayPath} size={14} />
        </span>
        <span className="turn-changes-card__file-name">{name}</span>
        {/* rtl keeps the end of a long directory visible; bdi keeps it readable. */}
        <span className="turn-changes-card__file-dir">
          <bdi>{dir}</bdi>
        </span>
        {tag ? <span className="turn-changes-card__tag">{tag}</span> : null}
        <ChangeCounts additions={file.additions} deletions={file.deletions} />
      </button>
    </li>
  );
}

/**
 * The files a turn changed, shown under the turn's last message. A file
 * opens its diff in the right pane; "View changes" opens the whole turn.
 */
export default function TurnChangesCard({
  threadId,
  turnId,
  store,
  onOpen,
}: {
  threadId: string;
  turnId: string;
  store: TurnChangesStore;
  onOpen(turnId: string, path: string | null): void;
}) {
  const entry = useSyncExternalStore(store.subscribe, () =>
    store.get(threadId, turnId),
  );
  useEffect(() => {
    store.ensure(threadId, turnId);
  }, [store, threadId, turnId]);
  const [expanded, setExpanded] = useState(false);
  if (entry?.status !== "ready" || entry.summary.files.length === 0)
    return null;
  const { files, additions, deletions } = entry.summary;
  const shown =
    expanded || files.length <= COLLAPSED_FILES + 1
      ? files
      : files.slice(0, COLLAPSED_FILES);
  const hidden = files.length - shown.length;
  return (
    <section
      className="turn-changes-card"
      aria-label="Files changed in this turn"
      data-turn-changes={turnId}
    >
      <div className="turn-changes-card__head">
        <span className="turn-changes-card__icon" aria-hidden="true">
          <FileDiff size={16} />
        </span>
        <div className="turn-changes-card__title">
          <span className="turn-changes-card__label">
            Edited {files.length} {files.length === 1 ? "file" : "files"}
          </span>
          <ChangeCounts additions={additions} deletions={deletions} />
        </div>
        <button
          type="button"
          className="turn-changes-card__view"
          onClick={() => onOpen(turnId, null)}
        >
          View changes
        </button>
      </div>
      <ul className="turn-changes-card__files">
        {shown.map((file) => (
          <FileRow
            key={file.path}
            file={file}
            onOpen={(path) => onOpen(turnId, path)}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <button
          type="button"
          className="turn-changes-card__more"
          onClick={() => setExpanded(true)}
        >
          Show {hidden} more {hidden === 1 ? "file" : "files"}
        </button>
      ) : null}
    </section>
  );
}
