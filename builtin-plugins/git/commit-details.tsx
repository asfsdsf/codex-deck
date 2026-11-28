// The preview pane's Details tab, adapted from dsh-better-sidebar's
// CommitDetails.tsx (MIT, see web/components/deepseek/LICENSE.better-sidebar).
import { useState } from "react";
import { Check, Clock, Copy, User } from "lucide-react";
import { SafeMarkdown } from "../../web/components/safe-markdown";
import { messageBodyOf, refPills, relativeTime } from "./graph-layout";
import { RefPill, type SelectedCommit } from "./git-graph";
import { copyText } from "./git-ui";

export default function CommitDetails({ commit }: { commit: SelectedCommit }) {
  const { entry, remotes, slot } = commit;
  const body = messageBodyOf(entry);
  const [copied, setCopied] = useState(false);
  return (
    <section className="right-pane-git__details" aria-label="Commit details">
      <strong className="right-pane-git__detail-subject">
        {entry.subject}
      </strong>
      <div className="right-pane-git__meta-row">
        <span className="right-pane-git__meta-glyph" aria-hidden="true">
          <User />
        </span>
        <span className="right-pane-git__meta-value">{entry.author}</span>
      </div>
      <div className="right-pane-git__meta-row">
        <span className="right-pane-git__meta-glyph" aria-hidden="true">
          <Clock />
        </span>
        <span className="right-pane-git__meta-value">
          {relativeTime(entry.date)} · {entry.date}
        </span>
      </div>
      <div className="right-pane-git__meta-row">
        <code className="right-pane-git__hash-chip">{entry.hashFull}</code>
        <button
          type="button"
          className="right-pane-git__icon-button"
          aria-label={copied ? "Copied" : "Copy full hash"}
          title={copied ? "Copied" : "Copy full hash"}
          onClick={() => {
            void copyText(entry.hashFull).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <Check /> : <Copy />}
        </button>
      </div>
      <div className="right-pane-git__meta-row">
        <span className="right-pane-git__meta-label">Parents</span>
        <span className="right-pane-git__parents">
          {entry.parents.length === 0 ? (
            <span className="right-pane-git__dash">—</span>
          ) : (
            entry.parents.map((parent) => (
              <code
                key={parent}
                className="right-pane-git__hash-chip"
                title={parent}
              >
                {parent.slice(0, 7)}
              </code>
            ))
          )}
        </span>
      </div>
      {entry.refs.length > 0 ? (
        <div className="right-pane-git__detail-refs">
          {refPills(entry.refs, remotes).map((pill) => (
            <RefPill key={pill.name} pill={pill} slot={slot} />
          ))}
        </div>
      ) : null}
      {body ? (
        <div className="right-pane-git__message-body">
          <SafeMarkdown content={body} />
        </div>
      ) : null}
    </section>
  );
}
