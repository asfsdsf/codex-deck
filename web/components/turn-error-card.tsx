import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Loader2,
  X,
} from "lucide-react";
import { formatLocalTimestamp } from "../utils";
import {
  formatTurnErrorDetail,
  getTurnErrorCopyText,
  isLongTurnErrorDetail,
} from "../turn-error-notice";

export interface TurnErrorCardProps {
  message: string;
  detail: string | null;
  /** Codex is retrying the response; the turn is still running. */
  retrying: boolean;
  receivedAt?: number | null;
  /** The transcript already shows the message, so only the details are new. */
  messageInTranscript?: boolean;
  onDismiss?: () => void;
}

async function writeClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API needs a secure context; plain-http remote pages fall back.
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  }
}

/**
 * A Codex turn error shown in the transcript where the response would have
 * been: the whole message, its details, and copy/dismiss actions.
 */
export function TurnErrorCard({
  message,
  detail: rawDetail,
  retrying,
  receivedAt = null,
  messageInTranscript = false,
  onDismiss,
}: TurnErrorCardProps) {
  const detail = formatTurnErrorDetail(message, rawDetail);
  const longDetail = detail ? isLongTurnErrorDetail(detail) : false;
  const [detailOpen, setDetailOpen] = useState(!longDetail);
  const [copied, setCopied] = useState(false);
  const detailId = useId();
  const detailRef = useRef<HTMLPreElement>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDetailOpen(!longDetail);
  }, [detail, longDetail]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    },
    [],
  );

  if (messageInTranscript && !detail) {
    return null;
  }

  const shownMessage =
    message.trim() || (retrying ? "Reconnecting..." : "Codex turn failed.");
  const timestamp = formatLocalTimestamp(receivedAt);
  const title = messageInTranscript
    ? "Error details"
    : retrying
      ? "Connection interrupted"
      : "Turn failed";
  const detailLineCount = detail ? detail.split("\n").length : 0;
  const tone = retrying
    ? {
        card: "border-amber-500/35 bg-amber-500/10 text-amber-100",
        icon: "text-amber-300",
        muted: "text-amber-200/75",
        button:
          "text-amber-200/85 hover:bg-amber-500/15 hover:text-amber-100 focus-visible:ring-amber-400/60",
        detail: "border-amber-500/20 bg-amber-950/45 text-amber-100/90",
      }
    : {
        card: "border-rose-500/35 bg-rose-500/10 text-rose-100",
        icon: "text-rose-300",
        muted: "text-rose-200/75",
        button:
          "text-rose-200/85 hover:bg-rose-500/15 hover:text-rose-100 focus-visible:ring-rose-400/60",
        detail: "border-rose-500/20 bg-rose-950/45 text-rose-100/90",
      };
  const buttonClass = `inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 ${tone.button}`;

  const handleCopy = () => {
    void writeClipboardText(getTurnErrorCopyText(shownMessage, rawDetail)).then(
      () => {
        setCopied(true);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopied(false);
        }, 1500);
      },
    );
  };

  const handleToggleDetail = () => {
    const opening = !detailOpen;
    setDetailOpen(opening);
    if (opening) {
      requestAnimationFrame(() =>
        detailRef.current?.scrollIntoView({ block: "nearest" }),
      );
    }
  };

  return (
    <section
      data-turn-error
      role={retrying ? "status" : "alert"}
      aria-live={retrying ? "polite" : "assertive"}
      className={`mt-2 rounded-xl border px-3 py-2.5 ${tone.card}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        {retrying ? (
          <Loader2
            className={`h-3.5 w-3.5 shrink-0 animate-spin ${tone.icon}`}
            aria-hidden="true"
          />
        ) : (
          <AlertTriangle
            className={`h-3.5 w-3.5 shrink-0 ${tone.icon}`}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wide">
          {title}
        </span>
        {timestamp && (
          <span
            className={`hidden shrink-0 font-mono text-[10px] sm:inline ${tone.muted}`}
          >
            {timestamp}
          </span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={handleCopy}
          className={buttonClass}
          title="Copy the error message and details"
          aria-label={copied ? "Copied" : "Copy error"}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
        </button>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className={`${buttonClass} w-7 justify-center px-0`}
            title="Dismiss"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {!messageInTranscript && (
        <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">
          {shownMessage}
        </p>
      )}

      {detail && (
        <div className="mt-2">
          <button
            type="button"
            onClick={handleToggleDetail}
            aria-expanded={detailOpen}
            aria-controls={detailId}
            className={`-ml-1 inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 ${tone.button}`}
          >
            <ChevronRight
              className={`h-3 w-3 transition-transform ${detailOpen ? "rotate-90" : ""}`}
              aria-hidden="true"
            />
            <span>Details</span>
            {!detailOpen && detailLineCount > 1 && (
              <span className={`font-normal ${tone.muted}`}>
                · {detailLineCount} lines
              </span>
            )}
          </button>
          {detailOpen && (
            <pre
              id={detailId}
              ref={detailRef}
              className={`mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border px-2.5 py-2 font-mono text-[11px] leading-relaxed [overflow-wrap:anywhere] ${tone.detail}`}
            >
              {detail}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}

export default TurnErrorCard;
