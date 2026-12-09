import { useCallback, useEffect, useState } from "react";

export interface PageFullscreen {
  /** False where the browser does not allow it, such as Safari on iPhone. */
  supported: boolean;
  active: boolean;
  toggle: () => void;
}

function isSupported(): boolean {
  return (
    typeof document !== "undefined" &&
    document.fullscreenEnabled === true &&
    typeof document.documentElement.requestFullscreen === "function"
  );
}

function isActive(): boolean {
  return typeof document !== "undefined" && !!document.fullscreenElement;
}

/** The whole page in the browser's full screen, and a toggle for it. */
export function usePageFullscreen(): PageFullscreen {
  const [supported] = useState(isSupported);
  const [active, setActive] = useState(isActive);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setActive(isActive());
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  // Call from a click: browsers only enter full screen on a user gesture.
  const toggle = useCallback(() => {
    const change = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen({ navigationUI: "hide" });
    // A refusal (no gesture, a permissions policy) leaves the page as it is.
    void Promise.resolve(change).catch(() => {});
  }, []);

  return { supported, active, toggle };
}
