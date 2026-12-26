// Per-file diff blocks modelled on dsh-better-sidebar's DiffFiles (MIT, see
// web/components/deepseek/LICENSE.better-sidebar).
import { memo, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  detectPatchLanguageFromPath,
  highlightPatchCode,
} from "../../web/components/patch-text-renderer";
import { CodeLineGroups } from "../../web/components/code-line-groups";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { parseUnifiedDiff, type DiffFile } from "./diff-parse";
import { PlusMinus } from "./git-ui";

/** A file whose rows exceed this starts folded and names its size instead. */
const LARGE_FILE_ROWS = 1000;
/** Files after this many rendered rows start folded. */
const TOTAL_ROWS_BUDGET = 5000;

const DiffRows = memo(function DiffRows({
  file,
  hideLineNumbers,
}: {
  file: DiffFile;
  hideLineNumbers?: boolean;
}) {
  const language = detectPatchLanguageFromPath(file.path).highlight;
  return (
    <div className="right-pane-git__diff-rows">
      <CodeLineGroups lines={file.rows} language={language}>
        {(row, index, highlight) =>
          row.kind === "hunk" ? (
            <div
              key={index}
              className="right-pane-git__diff-row"
              data-kind="hunk"
            >
              <span className="right-pane-git__diff-hunk">{row.text}</span>
            </div>
          ) : row.kind === "meta" ? (
            <div
              key={index}
              className="right-pane-git__diff-row"
              data-kind="meta"
            >
              <span className="right-pane-git__line-no" />
              <span className="right-pane-git__sign" />
              <span className="right-pane-git__diff-text">{row.text}</span>
            </div>
          ) : (
            <div
              key={index}
              className="right-pane-git__diff-row"
              data-kind={row.kind}
            >
              <span className="right-pane-git__line-no">
                {hideLineNumbers
                  ? null
                  : row.kind === "del"
                    ? row.oldLine
                    : row.newLine}
              </span>
              <span className="right-pane-git__sign">
                {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
              </span>
              {highlight ? (
                <span
                  className="right-pane-git__diff-text patch-syntax"
                  dangerouslySetInnerHTML={{
                    __html: highlightPatchCode(row.text, language),
                  }}
                />
              ) : (
                <span className="right-pane-git__diff-text patch-syntax">
                  {row.text || "\u00a0"}
                </span>
              )}
            </div>
          )
        }
      </CodeLineGroups>
    </div>
  );
});

function FileBlock({
  file,
  initiallyOpen,
  single,
  hideLineNumbers,
}: {
  file: DiffFile;
  initiallyOpen: boolean;
  single: boolean;
  hideLineNumbers?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const empty = file.rows.length === 0;
  return (
    <div className="right-pane-git__diff-file" data-diff-file={file.path}>
      {single ? null : (
        <button
          type="button"
          className="right-pane-git__diff-file-head"
          aria-expanded={open}
          disabled={empty}
          title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight
            aria-hidden="true"
            className="right-pane-git__chevron"
            data-open={open && !empty ? "true" : undefined}
          />
          <FileTypeIcon path={file.path} size={14} />
          <span className="right-pane-git__diff-file-name">
            {file.path.split("/").at(-1)}
          </span>
          <span className="right-pane-git__diff-file-dir">
            {file.path.includes("/")
              ? file.path.slice(0, file.path.lastIndexOf("/"))
              : ""}
          </span>
          {file.tag === "new" ? (
            <span className="right-pane-git__file-tag">New file</span>
          ) : file.tag === "deleted" ? (
            <span className="right-pane-git__file-tag">Deleted</span>
          ) : file.tag === "renamed" && file.oldPath ? (
            <span className="right-pane-git__file-tag" title={file.oldPath}>
              ← {file.oldPath.split("/").at(-1)}
            </span>
          ) : null}
          {file.binary ? (
            <span className="right-pane-git__file-tag">Binary</span>
          ) : (
            <PlusMinus additions={file.additions} deletions={file.deletions} />
          )}
        </button>
      )}
      {open && !empty ? (
        <DiffRows file={file} hideLineNumbers={hideLineNumbers} />
      ) : null}
      {single && !open && !empty ? (
        <button
          type="button"
          className="right-pane-git__expand"
          onClick={() => setOpen(true)}
        >
          Show {file.additions + file.deletions} changed lines
        </button>
      ) : null}
      {single && empty ? (
        <div className="right-pane-git__notice">
          {file.binary
            ? "Binary file; no text changes to show."
            : file.tag === "renamed"
              ? `Renamed from ${file.oldPath ?? "another path"} without content changes.`
              : "No text changes"}
        </div>
      ) : null}
    </div>
  );
}

export default function DiffFiles({
  diff,
  truncated,
  hideLineNumbers,
}: {
  diff: string;
  truncated?: boolean;
  /** The hunks' line numbers are placeholders (patches without them). */
  hideLineNumbers?: boolean;
}) {
  const files = useMemo(() => parseUnifiedDiff(diff), [diff]);
  return (
    <ParsedDiffFiles
      files={files}
      truncated={truncated}
      hideLineNumbers={hideLineNumbers}
    />
  );
}

export function ParsedDiffFiles({
  files,
  truncated,
  hideLineNumbers,
}: {
  files: DiffFile[];
  truncated?: boolean;
  hideLineNumbers?: boolean;
}) {
  const initial = useMemo(() => {
    let budget = 0;
    return files.map((file) => {
      const open =
        file.rows.length <= LARGE_FILE_ROWS && budget <= TOTAL_ROWS_BUDGET;
      budget += file.rows.length;
      return open;
    });
  }, [files]);
  if (files.length === 0)
    return (
      <div className="right-pane-git__notice" data-page="true">
        No text changes
      </div>
    );
  return (
    <div className="right-pane-git__diff-files">
      {truncated ? (
        <div className="right-pane-git__notice" data-kind="warn">
          This patch is too large to show in full; later files are cut off.
        </div>
      ) : null}
      {files.map((file, index) => (
        <FileBlock
          key={`${index}:${file.path}`}
          file={file}
          initiallyOpen={initial[index] ?? false}
          single={files.length === 1}
          hideLineNumbers={hideLineNumbers}
        />
      ))}
    </div>
  );
}
