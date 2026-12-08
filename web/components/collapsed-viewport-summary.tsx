import type { JSX } from "react";
import type {
  CollapsedViewportLine,
  CollapsedViewportSegment,
} from "../message-viewport-groups";
import { useHighlightedShellCommand } from "./tool-renderers/shell-highlight";

function getCollapsedSegmentClassName(
  segment: CollapsedViewportSegment,
): string {
  switch (segment.kind) {
    case "label":
      return "font-medium text-zinc-200";
    case "detail":
      return "text-zinc-300";
    case "path":
      return "text-zinc-400";
    case "query":
      return "text-zinc-400";
    case "range":
      return "text-zinc-400";
    case "count-add":
      return "text-emerald-300";
    case "count-remove":
      return "text-rose-300";
    case "punctuation":
      return "text-zinc-500";
    case "command":
      return "command-syntax text-zinc-100";
    case "error":
      return "text-rose-200";
    case "goal":
      return "font-semibold text-emerald-200";
    default:
      return "text-inherit";
  }
}

function getCollapsedSegmentSpacingClassName(
  segment: CollapsedViewportSegment,
  index: number,
): string {
  if (segment.kind === "punctuation") {
    return segment.text === "(" || segment.text === ")" ? "" : "mx-1";
  }

  return index === 0 ? "" : "ml-1";
}

function ShellHighlightedInlineCommand(props: {
  command: string;
  className: string;
}) {
  const { command, className } = props;
  const highlightedCommand = useHighlightedShellCommand(command);

  return (
    <span
      className={`command-syntax-inline ${className}`}
      dangerouslySetInnerHTML={{ __html: highlightedCommand }}
    />
  );
}

export function CollapsedViewportSummary(props: {
  line: CollapsedViewportLine;
  /** Replaces the outer span's layout classes. */
  className?: string;
}): JSX.Element {
  const { line } = props;
  const className =
    props.className ?? "block min-w-0 flex-1 truncate whitespace-nowrap";

  if (Array.isArray(line.segments) && line.segments.length > 0) {
    return (
      <span className={className}>
        {line.segments.map((segment, index) => {
          const className = getCollapsedSegmentClassName(segment);
          const spacingClassName = getCollapsedSegmentSpacingClassName(
            segment,
            index,
          );

          if (segment.kind === "command") {
            return (
              <ShellHighlightedInlineCommand
                key={`${segment.kind}:${index}:${segment.text}`}
                command={segment.text}
                className={`${className} ${spacingClassName} whitespace-pre`}
              />
            );
          }

          return (
            <span
              key={`${segment.kind}:${index}:${segment.text}`}
              className={`${className} ${spacingClassName}`}
            >
              {segment.text}
            </span>
          );
        })}
      </span>
    );
  }

  return (
    <span className={props.className ?? "min-w-0 flex-1 truncate"}>
      {line.text}
    </span>
  );
}
