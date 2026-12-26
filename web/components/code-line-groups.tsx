import { useEffect, useRef, useState, type ReactNode } from "react";

// Keep every line in the document for find, selection and scroll geometry.
// Token spans dominate large previews, so add them once, near the viewport.
const GROUP_LINES = 32;

function LineGroup({
  eager,
  children,
}: {
  eager: boolean;
  children: (highlight: boolean) => ReactNode;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(eager);

  useEffect(() => {
    const element = group.current;
    if (!element || revealed) return;
    if (eager) {
      setRevealed(true);
      return;
    }
    const reveal = () => {
      // Replacing a selection endpoint with token spans would collapse the
      // selection. Wait until the reader has finished copying the text.
      const selection = document.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        (element.contains(selection.anchorNode) ||
          element.contains(selection.focusNode))
      ) {
        document.addEventListener("selectionchange", reveal, { once: true });
        return;
      }
      setRevealed(true);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          reveal();
        }
      },
      // Files scrolls the pre itself. Git scrolls an enclosing pane.
      {
        root:
          element.closest(".right-pane-git__pane-body") ??
          element.parentElement,
        rootMargin: "320px 0px",
      },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      document.removeEventListener("selectionchange", reveal);
    };
  }, [eager, revealed]);
  return <div ref={group}>{children(eager || revealed)}</div>;
}

export function CodeLineGroups<T>({
  lines,
  language,
  focusIndex,
  children,
}: {
  lines: readonly T[];
  language: string | null;
  focusIndex?: number;
  children: (line: T, index: number, highlight: boolean) => ReactNode;
}) {
  // Markdown can wrap and change line heights when styled, so render it eagerly.
  const eager =
    language === "markdown" || typeof IntersectionObserver === "undefined";
  const groups: ReactNode[] = [];
  for (let start = 0; start < lines.length; start += GROUP_LINES) {
    const end = Math.min(start + GROUP_LINES, lines.length);
    const focused =
      focusIndex !== undefined && focusIndex >= start && focusIndex < end;
    const render = (highlight: boolean) => {
      const rows: ReactNode[] = [];
      for (let i = start; i < end; i++)
        rows.push(children(lines[i], i, !!language && highlight));
      return rows;
    };
    groups.push(
      <LineGroup
        key={start}
        eager={!language || eager || start === 0 || focused}
      >
        {render}
      </LineGroup>,
    );
  }
  return groups;
}
