import { useEffect, useState } from "react";

/**
 * Below this width the left and right panes cover the whole page instead of
 * sitting beside the conversation. Keep it in step with the `.pane-left` and
 * `.pane-right` rules in `web/index.css` and `web/components/right-pane.css`.
 */
export const SIDE_PANES_COVER_PAGE_QUERY = "(width < 768px)";

function matches(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return false;
  return window.matchMedia(query).matches;
}

/** Whether a CSS media query matches, updated when it starts or stops. */
export function useMediaQuery(query: string): boolean {
  const [isMatch, setIsMatch] = useState(() => matches(query));

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    )
      return;
    const list = window.matchMedia(query);
    const update = () => setIsMatch(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);

  return isMatch;
}
